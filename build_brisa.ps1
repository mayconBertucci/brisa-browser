$env:RUSTUP_HOME = 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\.toolchain\rustup'
$env:CARGO_HOME = 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\.toolchain\cargo'
$env:Path = 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\.toolchain\llvm-mingw-20261117-msvcrt-x86_64\bin;' + $env:Path
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\.toolchain\llvm-mingw-20261117-msvcrt-x86_64\bin\x86_64-w64-mingw32-clang.exe'
$env:RUSTFLAGS = '-C linker-flavor=gcc -C link-self-contained=yes'
Set-Location 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\target\signpath-public-source'
& 'B:\Users\GeNay\Maycon\Documents\ChatGPT\Meus estudos\Navegador Leve\.toolchain\cargo\bin\cargo.exe' build --release --locked