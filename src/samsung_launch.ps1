# A single, direct TLS connection to the selected Samsung. Never follow redirects.
$ErrorActionPreference = 'Stop'
$config = [Console]::ReadLine() | ConvertFrom-Json
$ip = [Net.IPAddress]::Parse($config.ip)
$key = [Convert]::FromBase64String($config.key)
if ($key.Length -ne 32) { exit 1 }
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'BrisaBrowser\TV'
$file = Join-Path $folder (([BitConverter]::ToString($key)).Replace('-','') + '.bin')
Add-Type -AssemblyName System.Security
$utf = [Text.Encoding]::UTF8
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$saved = $null
if ([IO.File]::Exists($file)) {
    $encrypted = [IO.File]::ReadAllBytes($file)
    $saved = $utf.GetString([Security.Cryptography.ProtectedData]::Unprotect($encrypted,$key,$scope)) | ConvertFrom-Json
    if ($saved.pin -notmatch '^[A-F0-9-]{95}$') { exit 1 }
}
# TV certificates are self-signed. Bind the first approved certificate to this
# device before any later request can contain a saved Samsung credential.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
public static class BrisaSamsung {
    public static string Fingerprint;
    public static SslStream Connect(Stream stream, string name, string pin) {
        var tls = new SslStream(stream, false, (sender, cert, chain, errors) => {
            if (cert == null) return false;
            using (var sha = SHA256.Create())
                Fingerprint = BitConverter.ToString(sha.ComputeHash(cert.GetRawCertData()));
            return String.IsNullOrEmpty(pin) || Fingerprint == pin;
        });
        tls.AuthenticateAsClient(name);
        return tls;
    }
    public static WebSocket Upgrade(Stream tls, string host, string path) {
        var random = new byte[16];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(random);
        var key = Convert.ToBase64String(random);
        var ascii = Encoding.ASCII;
        var request = ascii.GetBytes("GET "+path+" HTTP/1.1\r\nHost: "+host+"\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: "+key+"\r\n\r\n");
        tls.Write(request,0,request.Length);
        string expected;
        using (var sha = SHA1.Create())
            expected = Convert.ToBase64String(sha.ComputeHash(ascii.GetBytes(key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        var buffer = new byte[8192];
        int n=0;
        while (true) {
            int b=tls.ReadByte();
            if (b<0 || n>=buffer.Length) throw new IOException();
            buffer[n++]=(byte)b;
            if (n>=4 && b==10 && buffer[n-2]==13 && buffer[n-3]==10 && buffer[n-4]==13) break;
        }
        var lines=ascii.GetString(buffer,0,n).Split('\n');
        if (!lines[0].StartsWith("HTTP/1.1 101 ")) throw new IOException();
        bool accepted=false, upgrade=false;
        foreach (var line in lines) {
            int i=line.IndexOf(':');
            if(i<0) continue;
            var value=line.Substring(i+1).Trim();
            switch(line.Substring(0,i).ToLowerInvariant()) {
              case "sec-websocket-accept": accepted=value==expected; break;
              case "upgrade": upgrade=value.ToLowerInvariant()=="websocket"; break;
            }
        }
        if(!accepted || !upgrade) throw new IOException();
        return WebSocket.CreateClientWebSocket(tls,null,8192,8192,TimeSpan.FromSeconds(15),false,WebSocket.CreateClientBuffer(8192,8192));
    }
}
'@
$tcp = [Net.Sockets.TcpClient]::new()
$cancel = [Threading.CancellationTokenSource]::new(35000)
try {
    if (!$tcp.ConnectAsync($ip,8002).Wait(4000)) { exit 1 }
    $tcp.ReceiveTimeout = 7000
    $tcp.SendTimeout = 7000
    $tls = [BrisaSamsung]::Connect($tcp.GetStream(),$ip.ToString(),[string]$saved.pin)
    $name = [Convert]::ToBase64String($utf.GetBytes('Brisa Play'))
    $path = '/api/v2/channels/samsung.remote.control?name=' + [uri]::EscapeDataString($name)
    if ($saved.token) { $path += '&token=' + [uri]::EscapeDataString($saved.token) }
    $ws = [BrisaSamsung]::Upgrade($tls,($ip.ToString()+':8002'),$path)
    $buf = [byte[]]::new(65536)
    for ($i=0; $i -lt 12; $i++) {
        $size = 0
        do {
            if ($size -ge $buf.Length) { exit 1 }
            $chunk = [ArraySegment[byte]]::new($buf,$size,$buf.Length-$size)
            $res = $ws.ReceiveAsync($chunk,$cancel.Token).GetAwaiter().GetResult()
            if ($res.MessageType -ne 'Text') { exit 1 }
            $size += $res.Count
        } until ($res.EndOfMessage)
        $message = $utf.GetString($buf,0,$size) | ConvertFrom-Json
        if ($message.event -eq 'ms.channel.unauthorized') {
            if ($saved.token) {
                $saved.token = ''
                $record = $saved | ConvertTo-Json -Compress
                [IO.File]::WriteAllBytes($file,[Security.Cryptography.ProtectedData]::Protect($utf.GetBytes($record),$key,$scope))
            }
            exit 1
        }
        if ($message.event -ne 'ms.channel.connect') { continue }
        $token = [string]$message.data.token
        if (!$token) { $token = [string]$saved.token }
        if ($token.Length -gt 1024) { exit 1 }
        $data = @{action_type='NATIVE_LAUNCH';appId='org.tizen.browser';metaTag=$config.link}
        $body = @{method='ms.channel.emit';params=@{event='ed.apps.launch';to='host';data=$data}} | ConvertTo-Json -Compress -Depth 5
        $ws.SendAsync([ArraySegment[byte]]::new($utf.GetBytes($body)),'Text',$true,$cancel.Token).GetAwaiter().GetResult() | Out-Null
        $record = @{pin=[BrisaSamsung]::Fingerprint;token=$token} | ConvertTo-Json -Compress
        $null = [IO.Directory]::CreateDirectory($folder)
        [IO.File]::WriteAllBytes($file,[Security.Cryptography.ProtectedData]::Protect($utf.GetBytes($record),$key,$scope))
        Start-Sleep -Milliseconds 400
        exit 0
    }
} finally {
    if ($ws) { $ws.Dispose() }
    $tcp.Dispose()
    $cancel.Dispose()
}
exit 1
