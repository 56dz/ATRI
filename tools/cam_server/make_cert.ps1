param(
    [string]$LanIp = "<YOUR_LAN_IP>",
    [string]$OutPath = (Join-Path $PSScriptRoot "cert.pfx"),
    [string]$Password = "atri-cam"
)

$ErrorActionPreference = "Stop"

$ext = "2.5.29.17={text}DNS=localhost&IPAddress=127.0.0.1&IPAddress=$LanIp"

$cert = New-SelfSignedCertificate `
    -Subject "CN=ATRI-Cam-Server" `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -FriendlyName "ATRI-Cam-Server" `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(2) `
    -TextExtension @($ext) `
    -KeyExportPolicy Exportable

$secPwd = ConvertTo-SecureString -String $Password -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath $OutPath -Password $secPwd | Out-Null

# Remove temporary cert from CurrentUser\My store so we keep the OS clean
Remove-Item -Path ("Cert:\CurrentUser\My\" + $cert.Thumbprint) -Force -ErrorAction SilentlyContinue

Write-Host "Generated PFX: $OutPath (SAN: localhost, 127.0.0.1, $LanIp)"
