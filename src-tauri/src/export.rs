//! Exportação dos relatórios.
//!
//! - Excel: a interface monta as planilhas (abas, colunas, linhas) e aqui
//!   só escrevemos o arquivo .xlsx com formatação de verdade (datas como
//!   datas, números como números), para dar para filtrar e somar no Excel.
//! - PDF: o próprio motor da janela (WebView2) "imprime" a tela de
//!   relatório num PDF, com os gráficos, sem abrir janela de impressão.

use rust_xlsxwriter::{Color, ExcelDateTime, Format, FormatAlign, Workbook};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Column {
    pub header: String,
    pub width: Option<f64>,
    /// text | int | num1 | num2 | pct | date
    pub kind: Option<String>,
}

#[derive(Deserialize)]
pub struct Sheet {
    pub name: String,
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<serde_json::Value>>,
}

pub fn write_xlsx(path: &str, sheets: &[Sheet]) -> Result<(), String> {
    let mut wb = Workbook::new();
    let header = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0xE24B4A))
        .set_align(FormatAlign::Center);
    let int = Format::new().set_num_format("0");
    let num1 = Format::new().set_num_format("0.0");
    let num2 = Format::new().set_num_format("0.00");
    let pct = Format::new().set_num_format("0%");
    let date = Format::new().set_num_format("dd/mm/yyyy");

    for sheet in sheets {
        let ws = wb.add_worksheet();
        // Excel limita nomes de abas a 31 caracteres
        let name: String = sheet.name.chars().take(31).collect();
        ws.set_name(name).map_err(|e| e.to_string())?;

        for (c, col) in sheet.columns.iter().enumerate() {
            let c = c as u16;
            ws.write_string_with_format(0, c, &col.header, &header).map_err(|e| e.to_string())?;
            ws.set_column_width(c, col.width.unwrap_or(14.0)).map_err(|e| e.to_string())?;
        }

        for (r, row) in sheet.rows.iter().enumerate() {
            let r = (r + 1) as u32;
            for (c, val) in row.iter().enumerate() {
                let kind = sheet.columns.get(c).and_then(|k| k.kind.as_deref()).unwrap_or("text");
                let c = c as u16;
                let res = match (kind, val) {
                    (_, serde_json::Value::Null) => continue,
                    ("date", serde_json::Value::String(s)) => match ExcelDateTime::parse_from_str(s) {
                        Ok(d) => ws.write_datetime_with_format(r, c, &d, &date).map(|_| ()),
                        Err(_) => ws.write_string(r, c, s).map(|_| ()),
                    },
                    (k, serde_json::Value::Number(n)) => {
                        let v = n.as_f64().unwrap_or(0.0);
                        let f = match k {
                            "int" => &int,
                            "num1" => &num1,
                            "pct" => &pct,
                            _ => &num2,
                        };
                        ws.write_number_with_format(r, c, v, f).map(|_| ())
                    }
                    (_, serde_json::Value::String(s)) => ws.write_string(r, c, s).map(|_| ()),
                    (_, other) => ws.write_string(r, c, other.to_string()).map(|_| ()),
                };
                res.map_err(|e| e.to_string())?;
            }
        }

        let last_col = sheet.columns.len().saturating_sub(1) as u16;
        ws.set_freeze_panes(1, 0).map_err(|e| e.to_string())?;
        if !sheet.rows.is_empty() && sheet.columns.len() > 1 {
            ws.autofilter(0, 0, sheet.rows.len() as u32, last_col).map_err(|e| e.to_string())?;
        }
    }

    wb.save(path).map_err(|e| format!("Não foi possível salvar o Excel: {e}"))
}

/// Gera o PDF da tela atual usando o WebView2 (A4, retrato, com fundos).
#[cfg(windows)]
pub fn print_to_pdf(win: &tauri::WebviewWindow, path: String) -> Result<(), String> {
    use std::sync::mpsc;
    use std::time::Duration;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_2, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, PCWSTR};

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let tx_err = tx.clone();
    win.with_webview(move |wv| {
        let run = || -> windows::core::Result<()> {
            unsafe {
                let core = wv.controller().CoreWebView2()?;
                let core7: ICoreWebView2_7 = core.cast()?;
                let env6: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
                let s = env6.CreatePrintSettings()?;
                s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                s.SetPageWidth(8.27)?; // A4 em polegadas
                s.SetPageHeight(11.69)?;
                s.SetMarginTop(0.45)?;
                s.SetMarginBottom(0.45)?;
                s.SetMarginLeft(0.45)?;
                s.SetMarginRight(0.45)?;
                s.SetShouldPrintBackgrounds(true)?;
                s.SetShouldPrintHeaderAndFooter(false)?;

                let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                    let _ = tx.send(if hr.is_ok() && ok.as_bool() {
                        Ok(())
                    } else {
                        Err("O WebView2 não conseguiu gerar o PDF".into())
                    });
                    Ok(())
                }));
                core7.PrintToPdf(PCWSTR(wide.as_ptr()), &s, &handler)?;
            }
            Ok(())
        };
        if let Err(e) = run() {
            let _ = tx_err.send(Err(format!("PDF indisponível: {e}")));
        }
    })
    .map_err(|e| e.to_string())?;

    rx.recv_timeout(Duration::from_secs(60))
        .map_err(|_| "O PDF demorou demais para ser gerado".to_string())?
}

#[cfg(not(windows))]
pub fn print_to_pdf(_win: &tauri::WebviewWindow, _path: String) -> Result<(), String> {
    Err("PDF direto só no Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_xlsx() {
        let sheets: Vec<Sheet> = serde_json::from_value(serde_json::json!([
            { "name": "Por dia", "columns": [
                { "header": "Data", "kind": "date" }, { "header": "Minutos", "kind": "int" },
                { "header": "Taxa", "kind": "pct" }, { "header": "Tarefa" } ],
              "rows": [["2026-12-04", 125, 0.8, "Planilha pós-venda"], ["2026-12-05", 0, null, null]] },
            { "name": "Um nome de aba muito comprido que passa de 31 letras", "columns": [{ "header": "A" }], "rows": [] }
        ])).unwrap();
        let p = std::env::temp_dir().join(format!("pomo_{}.xlsx", std::process::id()));
        write_xlsx(p.to_str().unwrap(), &sheets).unwrap();
        let bytes = std::fs::read(&p).unwrap();
        assert_eq!(&bytes[..2], b"PK"); // .xlsx é um zip
        std::fs::remove_file(p).ok();
    }
}
