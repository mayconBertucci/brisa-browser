$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$finder = New-Object -ComObject UPnP.UPnPDeviceFinder
$targets = @()
$names = @()
foreach ($device in $finder.FindByType('urn:schemas-upnp-org:device:MediaRenderer:1', 0)) {
    foreach ($service in $device.Services) {
        if ($service.ServiceTypeIdentifier -match '^urn:schemas-upnp-org:service:AVTransport:\d+$') {
            $targets += $service
            $ip = ''
            try { $ip = ([uri]$device.IconURL('image/png',48,48,24)).Host } catch {}
            if (!$ip) { try { $ip = ([uri]$device.PresentationURL).Host } catch {} }
            $hash = [Security.Cryptography.SHA256]::Create()
            try { $key = [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$device.UniqueDeviceName))) } finally { $hash.Dispose() }
            $names += @{ip=$ip;key=$key;name=([string]($device.FriendlyName + ' ' + $device.ModelName) -replace '[\p{C}]','').Trim()}
            break
        }
    }
    if ($targets.Count -ge 16) { break }
}
[Console]::WriteLine((ConvertTo-Json -Compress -InputObject $names))
if (!$targets.Count) { exit }
$request = [Console]::ReadLine() | ConvertFrom-Json
if ($null -eq $request -or $request.index -ge $targets.Count) { exit }
$target = $targets[$request.index]
function Invoke-Transport($action, [object[]]$parameters) {
    $outArgs = $null
    $null = $target.InvokeAction($action, $parameters, [ref]$outArgs)
    return $outArgs
}
function Read-Seconds([string]$value) {
    if ($value -match '^([0-9]+):([0-5][0-9]):([0-5][0-9])') {
        return 3600 * [int]$Matches[1] + 60 * [int]$Matches[2] + [int]$Matches[3]
    }
    return $null
}
$instance = [uint32]0
$url = [string]$request.url
$tracks = @{}
$tracks[$url] = 0
$track = 0
$queued = $false
$mime = if ($request.mpeg) { 'video/mpeg' } elseif ($request.hls) { 'application/vnd.apple.mpegurl' } else { 'video/mp4' }
$features = if ($request.hls) { '*' } else { 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000' }
$escaped = [Security.SecurityElement]::Escape($url)
$meta = '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="1" parentID="0" restricted="1"><dc:title>Brisa Play</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo="http-get:*:'  + $mime + ':' + $features + '">' + $escaped + '</res></item></DIDL-Lite>'
$null = Invoke-Transport 'SetAVTransportURI' @($instance, $url, $meta)
$null = Invoke-Transport 'Play' @($instance, '1')
for ($i=0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 500
    $info = Invoke-Transport 'GetTransportInfo' @($instance)
    if ($info[0] -eq 'PLAYING') {
        if ($request.seconds -gt 3) {
            try {
                $time = [TimeSpan]::FromSeconds($request.seconds).ToString('hh\:mm\:ss')
                $null = Invoke-Transport 'Seek' @($instance, 'REL_TIME', $time)
            } catch { }
        }
        [Console]::WriteLine('"playing"')
        while ($action = [Console]::ReadLine()) {
            try {
                $position = Invoke-Transport 'GetPositionInfo' @($instance)
                if ($position[3] -and $tracks.ContainsKey([string]$position[3])) {
                    if ($url -ne $position[3]) { $queued = $false }
                    $url = [string]$position[3]
                    $track = $tracks[$url]
                }
                $current = Read-Seconds $position[4]
                $duration = Read-Seconds $position[1]
                if ($action -eq 'position') {
                    $transport = Invoke-Transport 'GetTransportInfo' @($instance)
                    if ($position[3] -eq $url -or (!$position[3] -and $transport[0] -in 'STOPPED','TRANSITIONING')) {
                        [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{
                            track=$track; queued=$queued; seconds=$current; duration=$duration; paused=($transport[0] -eq 'PAUSED_PLAYBACK')
                            stopped=($transport[0] -eq 'STOPPED'); moving=($transport[0] -eq 'PLAYING')
                        }))
                        continue
                    }
                }
                if ($position[3] -ne $url) { [Console]::WriteLine('"changed"'); exit }
                if ($action.StartsWith('queue:')) {
                    $parts = $action -split ':',3
                    $nextUrl = $parts[2]
                    $nextMeta = $meta.Replace($escaped,[Security.SecurityElement]::Escape($nextUrl))
                    $null = Invoke-Transport 'SetNextAVTransportURI' @($instance,$nextUrl,$nextMeta)
                    $tracks[$nextUrl] = [int]$parts[1]
                    $queued = $true
                    [Console]::WriteLine('"ok"')
                    continue
                }
                switch ($action) {
                    'next' { $null = Invoke-Transport 'Next' @($instance) }
                    'unqueue' { $queued = $false; $null = Invoke-Transport 'SetNextAVTransportURI' @($instance,'','') }
                    'pause' { $null = Invoke-Transport 'Pause' @($instance) }
                    'resume' { $null = Invoke-Transport 'Play' @($instance, '1') }
                    'stop' { $null = Invoke-Transport 'Stop' @($instance) }
                    { $_ -in 'back','forward' } {
                        $offset = if ($action -eq 'back') { -10 } else { 10 }
                        if ($null -eq $current) { throw 'No position' }
                        $seconds = [Math]::Max(0, [int]($current + $offset))
                        if ($duration -gt 0) { $seconds = [Math]::Min($seconds, [int]($duration - 1)) }
                        $seek = [TimeSpan]::FromSeconds($seconds).ToString('hh\:mm\:ss')
                        $confirmed = $false
                        foreach ($unit in 'REL_TIME','ABS_TIME') {
                            try { $null = Invoke-Transport 'Seek' @($instance, $unit, $seek) } catch {
                                continue
                            }
                            for ($n=0; $n -lt 5; $n++) {
                                Start-Sleep -Milliseconds 350
                                $after = Invoke-Transport 'GetPositionInfo' @($instance)
                                if ($after[3] -ne $url) { throw 'Source changed' }
                                $actual = Read-Seconds $after[4]
                                if ($null -ne $actual -and [Math]::Abs($actual - $seconds) -le 3) { $confirmed=$true; break }
                            }
                            if ($confirmed) { break }
                        }
                        if (!$confirmed) { throw 'Seek unsupported' }
                    }
                    default { throw 'Unknown control' }
                }
                [Console]::WriteLine('"ok"')
                if ($action -eq 'stop') { exit }
            } catch {
                [Console]::WriteLine('"unsupported"')
            }
        }
        exit
    }
}
