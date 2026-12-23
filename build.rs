use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=assets/brisa.ico");
    println!("cargo:rerun-if-changed=assets/brisa.rc");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo supplies OUT_DIR"));
    let msvc = env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    let file = output.join(if msvc { "brisa.res" } else { "brisa-icon.o" });

    // Keep Windows executable metadata aligned with Cargo.toml.
    let version = env::var("CARGO_PKG_VERSION").expect("Cargo supplies the package version");
    let parts: Vec<u16> = version
        .split('.')
        .map(|part| part.parse().expect("Invalid numeric package version"))
        .collect();
    assert_eq!(parts.len(), 3, "Expected a three-part package version");
    let file_version = format!("{},{},{},0", parts[0], parts[1], parts[2]);
    let resource_template = fs::read_to_string("assets/brisa.rc")
        .expect("Could not read Windows resource template");
    let resource = resource_template
        .replace("@FILE_VERSION@", &file_version)
        .replace("@PRODUCT_VERSION@", &format!("{version}.0"));
    let resource_path = output.join("brisa-generated.rc");
    fs::write(&resource_path, resource).expect("Could not write generated Windows resource");

    let tool = if msvc { "rc.exe" } else { "windres.exe" };
    let mut command = Command::new(tool);
    if msvc {
        command
            .arg("/nologo")
            .arg("/fo")
            .arg(&file)
            .arg(&resource_path);
    } else {
        command
            .args(["-i"])
            .arg(&resource_path)
            .args(["-O", "coff", "-o"])
            .arg(&file);
    }
    let result = command
        .status()
        .expect("Não foi possível iniciar o compilador de recursos do Windows");
    assert!(result.success(), "Falha ao compilar o ícone do Brisa.");
    println!("cargo:rustc-link-arg-bins={}", file.display());
}
