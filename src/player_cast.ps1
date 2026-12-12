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
            $names += @{ip=$ip;name=([string]($device.FriendlyName + ' ' + $device.ModelName) -replace '[\p{C}]','').Trim()}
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
$instance = [uint32]0
$url = [string]$request.url
$mime = if ($request.hls) { 'application/vnd.apple.mpegurl' } else { 'video/mp4' }
$escaped = [Security.SecurityElement]::Escape($url)
$meta = '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="1" parentID="0" restricted="1"><dc:title>Brisa Play</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo="http-get:*:' + $mime + ':*">' + $escaped + '</res></item></DIDL-Lite>'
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
        exit
    }
}
