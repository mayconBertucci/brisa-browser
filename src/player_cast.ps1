$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;

[ComVisible(true)]
[Guid("415A984A-88B3-49F3-92AF-0508BEDF0D6C")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IBrisaDeviceFinderCallback
{
    void DeviceAdded(int findData, [MarshalAs(UnmanagedType.Interface)] object device);
    void DeviceRemoved(int findData, [MarshalAs(UnmanagedType.BStr)] string udn);
    void SearchComplete(int findData);
}

[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
public sealed class BrisaDeviceFinderCallback : IBrisaDeviceFinderCallback
{
    public readonly ConcurrentQueue<object> Devices = new ConcurrentQueue<object>();
    public int Completed;

    public void DeviceAdded(int findData, object device) { Devices.Enqueue(device); }
    public void DeviceRemoved(int findData, string udn) { }
    public void SearchComplete(int findData) { Interlocked.Exchange(ref Completed, 1); }
}
'@

$finder = New-Object -ComObject UPnP.UPnPDeviceFinder
$callback = New-Object BrisaDeviceFinderCallback
$devices = New-Object System.Collections.ArrayList
$findData = $finder.CreateAsyncFind('urn:schemas-upnp-org:device:MediaRenderer:1', 0, $callback)
$finder.StartAsyncFind($findData)
$deadline = [Environment]::TickCount64 + 11000
$lastFound = 0L
while ([Environment]::TickCount64 -lt $deadline) {
    $device = $null
    while ($callback.Devices.TryDequeue([ref]$device)) {
        [void]$devices.Add($device)
        $lastFound = [Environment]::TickCount64
        $device = $null
    }
    $now = [Environment]::TickCount64
    if ($devices.Count -gt 0 -and $now - $lastFound -ge 650) { break }
    if ([System.Threading.Volatile]::Read([ref]$callback.Completed) -ne 0) { break }
    Start-Sleep -Milliseconds 50
}
try { $finder.CancelAsyncFind($findData) } catch {}

$targets = @()
$names = @()
foreach ($device in $devices) {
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
function Read-Seconds([string]$value, [bool]$precise = $false) {
    if ($value -match '^([0-9]+):([0-5][0-9]):([0-5][0-9])(?:[.]([0-9]+))?') {
        $fraction = if ($precise -and $Matches[4]) { [double]('0.' + $Matches[4]) } else { 0 }
        return $fraction + 3600 * [int]$Matches[1] + 60 * [int]$Matches[2] + [int]$Matches[3]
    }
    return $null
}
$instance = [uint32]0
$url = [string]$request.url
$tracks = @{}
$tracks[$url] = 0
$track = 0
$queued = $false
$queuedUrl = ''
$replacementUrl = ''
$replacementUntil = [DateTime]::MinValue
$settleUntil = [DateTime]::MinValue
$unknownUri = ''
$unknownCount = 0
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
                $position = $null
                try { $position = Invoke-Transport 'GetPositionInfo' @($instance) }
                catch { if ($action -ne 'position' -and !$action.StartsWith('replace:')) { throw } }
                if ($null -eq $position) { $position = @($null,$null,$null,$null,$null) }
                $uri = [string]$position[3]
                if ($uri -and $tracks.ContainsKey($uri)) {
                    if ($url -ne $uri) {
                        $oldUrl = $url
                        $url = $uri
                        $track = $tracks[$url]
                        $tracks.Remove($oldUrl)
                        if ($uri -eq $queuedUrl) { $queued = $false; $queuedUrl = '' }
                        if ($uri -eq $replacementUrl) { $replacementUrl = '' }
                        $settleUntil = [DateTime]::UtcNow.AddSeconds(4)
                    }
                }
                $current = Read-Seconds $position[4] ($action -eq 'position')
                $duration = Read-Seconds $position[1]
                if ($action -eq 'position') {
                    $transport = Invoke-Transport 'GetTransportInfo' @($instance)
                    $state = [string]$transport[0]
                    $settling = [DateTime]::UtcNow -lt $settleUntil
                    if (!$uri -or $uri -eq $url -or $replacementUrl -or $settling -or $state -eq 'TRANSITIONING') {
                        $unknownCount = 0
                        $result = @{
                            track=$track; queued=$queued; seconds=$current; duration=$duration
                            paused=($state -eq 'PAUSED_PLAYBACK')
                            stopped=($state -eq 'STOPPED' -and !$settling -and !$replacementUrl)
                            moving=($state -eq 'PLAYING' -and $uri -eq $url)
                        }
                        if ($uri -ne $url -or $state -eq 'TRANSITIONING') {
                            $result.seconds = $null
                            $result.duration = $null
                        }
                        if ($replacementUrl -and [DateTime]::UtcNow -gt $replacementUntil) {
                            $result.failedTrack = $tracks[$replacementUrl]
                            $tracks.Remove($replacementUrl)
                            $replacementUrl = ''
                        }
                        [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $result))
                    } else {
                        if ($unknownUri -eq $uri) { $unknownCount++ }
                        else { $unknownUri = $uri; $unknownCount = 1 }
                        if ($unknownCount -ge 3) { [Console]::WriteLine('"changed"'); exit }
                        [Console]::WriteLine('{"transient":true}')
                    }
                    continue
                }
                if ($uri -and $uri -ne $url) {
                    [Console]::WriteLine('"unsupported"')
                    continue
                }
                if ($action.StartsWith('queue:') -or $action.StartsWith('replace:')) {
                    $parts = $action -split ':',3
                    $nextUrl = $parts[2]
                    $nextMeta = $meta.Replace($escaped,[Security.SecurityElement]::Escape($nextUrl))
                    if ($parts[0] -eq 'replace') {
                        # SetAVTransportURI is supported by renderers that omit the optional Next action.
                        $null = Invoke-Transport 'SetAVTransportURI' @($instance,$nextUrl,$nextMeta)
                        try {
                            $null = Invoke-Transport 'Play' @($instance,'1')
                        } catch {
                            try { $null = Invoke-Transport 'SetAVTransportURI' @($instance,$url,$meta.Replace($escaped,[Security.SecurityElement]::Escape($url))) } catch {}
                            throw
                        }
                        if ($replacementUrl) { $tracks.Remove($replacementUrl) }
                        if ($queuedUrl) { $tracks.Remove($queuedUrl) }
                        $queuedUrl = ''
                        $queued = $false
                        $replacementUrl = $nextUrl
                        $replacementUntil = [DateTime]::UtcNow.AddSeconds(15)
                        $settleUntil = [DateTime]::UtcNow.AddSeconds(7)
                    } else {
                        $null = Invoke-Transport 'SetNextAVTransportURI' @($instance,$nextUrl,$nextMeta)
                        if ($queuedUrl) { $tracks.Remove($queuedUrl) }
                        $queuedUrl = $nextUrl
                        $queued = $true
                    }
                    $tracks[$nextUrl] = [int]$parts[1]
                    [Console]::WriteLine('"ok"')
                    continue
                }
                switch ($action) {
                    'next' { $null = Invoke-Transport 'Next' @($instance) }
                    'unqueue' {
                        $null = Invoke-Transport 'SetNextAVTransportURI' @($instance,'','')
                        if ($queuedUrl) { $tracks.Remove($queuedUrl) }
                        $queuedUrl = ''
                        $queued = $false
                    }
                    'pause' { $null = Invoke-Transport 'Pause' @($instance); $settleUntil = [DateTime]::UtcNow.AddSeconds(4) }
                    'resume' { $null = Invoke-Transport 'Play' @($instance, '1'); $settleUntil = [DateTime]::UtcNow.AddSeconds(4) }
                    'stop' { $null = Invoke-Transport 'Stop' @($instance) }
                    { $_ -in 'back','forward' } {
                        $offset = if ($action -eq 'back') { -10 } else { 10 }
                        if ($null -eq $current) { throw 'No position' }
                        $seconds = [Math]::Max(0, [int]($current + $offset))
                        if ($duration -gt 0) { $seconds = [Math]::Min($seconds, [int]($duration - 1)) }
                        $seek = [TimeSpan]::FromSeconds($seconds).ToString('hh\:mm\:ss')
                        try {
                            $null = Invoke-Transport 'Seek' @($instance, 'REL_TIME', $seek)
                        } catch {
                            $null = Invoke-Transport 'Seek' @($instance, 'ABS_TIME', $seek)
                        }
                        $settleUntil = [DateTime]::UtcNow.AddSeconds(4)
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
