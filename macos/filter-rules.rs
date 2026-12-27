use std::{env, fs, io};

use adblock::lists::{FilterSet, ParseOptions};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let output = args.next().ok_or("Informe o arquivo de regras de saída.")?;
    let mut filters = FilterSet::new(true);
    for path in args {
        filters.add_filter_list(&fs::read_to_string(path)?, ParseOptions::default());
    }
    let (rules, used) = filters
        .into_content_blocking()
        .map_err(|()| io::Error::other("Não foi possível converter as regras para WebKit."))?;
    if used.is_empty() {
        return Err("Nenhuma regra disponível para o WebKit.".into());
    }
    serde_json::to_writer(io::BufWriter::new(fs::File::create(output)?), &rules)?;
    eprintln!("WebKit: {} regras convertidas.", rules.len());
    Ok(())
}
