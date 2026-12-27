use std::collections::HashMap;

fn cell(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// A table as CSV text, with a first line of column names. A missing or null field is empty.
pub fn to_csv(rows: &[HashMap<String, Option<String>>], columns: &[String]) -> String {
    let mut columns = columns.to_vec();
    columns.sort();
    let mut lines = vec![
        columns
            .iter()
            .map(|column| cell(column))
            .collect::<Vec<_>>()
            .join(","),
    ];
    for row in rows {
        let cells: Vec<String> = columns
            .iter()
            .map(|column| {
                cell(
                    row.get(column)
                        .and_then(|value| value.as_deref())
                        .unwrap_or(""),
                )
            })
            .collect();
        lines.push(cells.join(","));
    }
    lines.join("\n")
}
