//! `minuta-facilito selftest <file.wav>`: signs in with MINUTA_EMAIL / MINUTA_PASSWORD, records the
//! WAV as a meeting through the same code the app uses, and prints the minuta when it is ready.

use std::sync::Arc;

use crate::audio::capture::chunks_from_samples;
use crate::audio::dsp::chunk_path;
use crate::backend::{appsync, config, session::Session};

/// Reads a PCM16 or float32 WAV file as mono samples.
pub fn read_wav(bytes: &[u8]) -> Result<(Vec<f32>, u32), String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("No es un WAV".into());
    }
    let (mut pos, mut fmt) = (12, None);
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + len).min(bytes.len())];
        if id == b"fmt " {
            let u16_at = |i: usize| u16::from_le_bytes([body[i], body[i + 1]]);
            fmt = Some((u16_at(0), u16_at(2), u32::from_le_bytes(body[4..8].try_into().unwrap()), u16_at(14)));
        } else if id == b"data" {
            let (format, channels, rate, bits) = fmt.ok_or("WAV sin fmt")?;
            let ch = usize::from(channels.max(1));
            let samples: Vec<f32> = match (format, bits) {
                (1, 16) => body.as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0).collect(),
                (3, 32) => body.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect(),
                _ => return Err(format!("Formato WAV no soportado ({format}, {bits} bits)")),
            };
            let mono = samples.chunks(ch).map(|f| f.iter().sum::<f32>() / ch as f32).collect();
            return Ok((mono, rate));
        }
        pos += 8 + len + (len & 1);
    }
    Err("WAV sin datos".into())
}

pub fn run(args: &[String]) -> Result<(), String> {
    let path = args.first().ok_or("Uso: minuta-facilito selftest <archivo.wav>")?;
    let (samples, rate) = read_wav(&std::fs::read(path).map_err(|e| e.to_string())?)?;
    let email = std::env::var("MINUTA_EMAIL").map_err(|_| "Falta MINUTA_EMAIL")?;
    let password = std::env::var("MINUTA_PASSWORD").map_err(|_| "Falta MINUTA_PASSWORD")?;
    let cfg = Arc::new(config::load()?);
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    rt.block_on(async move {
        let (session, warning) = Session::sign_in(cfg.clone(), &email, &password).await?;
        println!("login ok ({}){}", session.email, warning.map(|w| format!(" — aviso: {w}")).unwrap_or_default());
        let restored = Session::restore(cfg.clone()).await?;
        println!("restore from keychain: {}", if restored.is_some() { "ok" } else { "none" });
        let projects = session.projects().await?;
        let project = projects.first().ok_or("El usuario no tiene proyectos")?;
        println!("{} proyectos; uso \"{}\"", projects.len(), project.name);
        let chunks = chunks_from_samples(&samples, rate);
        println!("{} bloques con voz", chunks.len());
        if chunks.is_empty() {
            return Err("No se detectó voz".into());
        }
        let meeting_id = session.create_meeting(&project.id, "Prueba app de escritorio").await?;
        let identity_id = session.identity_id().await?;
        println!("reunión {meeting_id}");
        for c in &chunks {
            let key = chunk_path(&identity_id, &meeting_id, c.start_ms, c.track);
            session.upload(&key, c.wav.clone()).await?;
            println!("subido {key} ({} bytes)", c.wav.len());
        }
        let duration = (samples.len() as f64 / f64::from(rate)).round() as u64;
        session.finish_meeting(&meeting_id, duration).await?;
        println!("processMeeting ok; esperando la minuta…");
        let (url, _) = session.gql_token().await?;
        for _ in 0..60 {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let token = session.id_token().await?;
            let m = appsync::meeting_summary(&session.http, &url, &token, &meeting_id).await?;
            let status = m["status"].as_str().unwrap_or("");
            println!("estado: {status}");
            if status == "DONE" || status == "ERROR" {
                println!("{}", serde_json::to_string_pretty(&m).unwrap_or_default());
                session.sign_out().await;
                return if status == "DONE" { Ok(()) } else { Err("La minuta terminó en ERROR".into()) };
            }
        }
        Err("La minuta no terminó en 5 minutos".into())
    })
}

/// `minuta-facilito record-test [segundos]`: records the microphone and the system output with the
/// app's recorder and prints each block and the peak levels, without uploading anything.
pub fn record(args: &[String]) -> Result<(), String> {
    use crate::audio::capture::{AudioEvent, Recorder};
    use crate::audio::dsp::Track;
    let seconds: u64 = args.first().and_then(|s| s.parse().ok()).unwrap_or(10);
    let recorder = Recorder::start(true, |event| match event {
        AudioEvent::Chunk(c) => println!("bloque {:?} desde {} ms, {} bytes", c.track, c.start_ms, c.wav.len()),
        AudioEvent::Reconnecting(t) => println!("reconectando {t:?}…"),
        AudioEvent::Reconnected(t) => println!("reconectado {t:?}"),
        AudioEvent::SysLost(e) => println!("se perdió el audio del sistema: {e}"),
        AudioEvent::MicError(e) => println!("error de micrófono: {e}"),
    })?;
    println!("grabando {seconds} s (audio del sistema: {})", recorder.capturing_sys);
    for i in 0..seconds {
        std::thread::sleep(std::time::Duration::from_secs(1));
        println!("{:>3}s  Yo {:.3}  Ellos {:.3}", i + 1, recorder.levels.get(Track::Mic), recorder.levels.get(Track::Sys));
    }
    recorder.stop();
    println!("listo");
    Ok(())
}
