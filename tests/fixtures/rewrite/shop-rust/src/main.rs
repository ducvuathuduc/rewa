use shop::report::report::report;

fn main() {
    let mut args = std::env::args().skip(1);
    let symbol = args.next().unwrap_or_else(|| "$".to_string());
    let lines: Vec<String> = args.collect();
    match report(&lines, &symbol) {
        Ok(text) => println!("{text}"),
        Err((_, message)) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    }
}
