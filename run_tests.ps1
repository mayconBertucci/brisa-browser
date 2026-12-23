node --version
echo "Running verify-browser.mjs..."
node verify-browser.mjs "target/release/brisa.exe" "" "" 2>&1
echo "Running verify-stremio-addons.mjs..."
node verify-stremio-addons.mjs "target/release/brisa.exe" 2>&1