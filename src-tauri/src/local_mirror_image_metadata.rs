use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImageMeasurements {
    pub width_pixels: u32,
    pub height_pixels: u32,
    pub pixel_count: u64,
    pub file_size_bytes: u64,
}

pub(super) fn measure(mime: &str, bytes: &[u8]) -> Result<ImageMeasurements, String> {
    let (width, height) = match mime {
        "image/png" => png_dimensions(bytes)?,
        "image/jpeg" => jpeg_dimensions(bytes)?,
        "image/webp" => webp_dimensions(bytes)?,
        _ => return Err("O formato não permite medir a resolução do retrato.".into()),
    };
    if width == 0 || height == 0 {
        return Err("O arquivo do retrato declara dimensões de imagem inválidas.".into());
    }
    Ok(ImageMeasurements {
        width_pixels: width,
        height_pixels: height,
        pixel_count: u64::from(width) * u64::from(height),
        file_size_bytes: bytes.len() as u64,
    })
}

fn png_dimensions(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.len() < 24
        || &bytes[..8] != b"\x89PNG\r\n\x1a\n"
        || bytes[8..12] != [0, 0, 0, 13]
        || &bytes[12..16] != b"IHDR"
    {
        return Err("O cabeçalho PNG do retrato está truncado ou inválido.".into());
    }
    Ok((
        u32::from_be_bytes(
            bytes[16..20]
                .try_into()
                .map_err(|_| "Cabeçalho PNG inválido.")?,
        ),
        u32::from_be_bytes(
            bytes[20..24]
                .try_into()
                .map_err(|_| "Cabeçalho PNG inválido.")?,
        ),
    ))
}

fn jpeg_dimensions(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.len() < 4 || bytes[..2] != [0xff, 0xd8] {
        return Err("O cabeçalho JPEG do retrato está truncado ou inválido.".into());
    }
    let mut offset = 2usize;
    while offset < bytes.len() {
        if bytes[offset] != 0xff {
            return Err("O marcador JPEG do retrato está inválido.".into());
        }
        while offset < bytes.len() && bytes[offset] == 0xff {
            offset += 1;
        }
        let marker = *bytes
            .get(offset)
            .ok_or("O cabeçalho JPEG do retrato está incompleto.")?;
        offset += 1;
        if marker == 0xd9 || marker == 0xda {
            break;
        }
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        let length_bytes = bytes
            .get(offset..offset + 2)
            .ok_or("O segmento JPEG do retrato está truncado.")?;
        let segment_length = usize::from(u16::from_be_bytes([length_bytes[0], length_bytes[1]]));
        if segment_length < 2 {
            return Err("O segmento JPEG do retrato tem comprimento inválido.".into());
        }
        let segment_end = offset
            .checked_add(segment_length)
            .filter(|end| *end <= bytes.len())
            .ok_or("O segmento JPEG do retrato excede o arquivo.")?;
        if is_start_of_frame(marker) {
            if segment_length < 7 {
                return Err("O segmento de resolução JPEG está truncado.".into());
            }
            let height = u32::from(u16::from_be_bytes([bytes[offset + 3], bytes[offset + 4]]));
            let width = u32::from(u16::from_be_bytes([bytes[offset + 5], bytes[offset + 6]]));
            return Ok((width, height));
        }
        offset = segment_end;
    }
    Err("O JPEG não contém um marcador de resolução reconhecido.".into())
}

fn is_start_of_frame(marker: u8) -> bool {
    matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf)
}

fn webp_dimensions(bytes: &[u8]) -> Result<(u32, u32), String> {
    if bytes.len() < 20 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return Err("O cabeçalho WebP do retrato está truncado ou inválido.".into());
    }
    let riff_size = u32::from_le_bytes(
        bytes[4..8]
            .try_into()
            .map_err(|_| "Cabeçalho WebP inválido.")?,
    );
    let riff_end = usize::try_from(riff_size)
        .ok()
        .and_then(|size| size.checked_add(8))
        .filter(|end| *end <= bytes.len() && *end >= 12)
        .ok_or("O tamanho RIFF do retrato WebP é inválido.")?;
    let mut offset = 12usize;
    while offset.checked_add(8).is_some_and(|end| end <= riff_end) {
        let chunk_kind = &bytes[offset..offset + 4];
        let chunk_size = u32::from_le_bytes(
            bytes[offset + 4..offset + 8]
                .try_into()
                .map_err(|_| "Chunk WebP inválido.")?,
        );
        let data_start = offset + 8;
        let data_end = data_start
            .checked_add(usize::try_from(chunk_size).map_err(|_| "Chunk WebP grande demais.")?)
            .filter(|end| *end <= riff_end)
            .ok_or("O chunk WebP do retrato excede o arquivo.")?;
        let data = &bytes[data_start..data_end];
        let dimensions = match chunk_kind {
            b"VP8X" if data.len() >= 10 => {
                Some((read_le24(&data[4..7]) + 1, read_le24(&data[7..10]) + 1))
            }
            b"VP8 " if data.len() >= 10 && data[3..6] == [0x9d, 0x01, 0x2a] => Some((
                u32::from(u16::from_le_bytes([data[6], data[7]]) & 0x3fff),
                u32::from(u16::from_le_bytes([data[8], data[9]]) & 0x3fff),
            )),
            b"VP8L" if data.len() >= 5 && data[0] == 0x2f => {
                let width_minus_one = u32::from(data[1]) | (u32::from(data[2] & 0x3f) << 8);
                let height_minus_one = u32::from(data[2] >> 6)
                    | (u32::from(data[3]) << 2)
                    | (u32::from(data[4] & 0x0f) << 10);
                Some((width_minus_one + 1, height_minus_one + 1))
            }
            b"VP8X" | b"VP8 " | b"VP8L" => {
                return Err("O chunk WebP de imagem está truncado ou inválido.".into());
            }
            _ => None,
        };
        if let Some(dimensions) = dimensions {
            return Ok(dimensions);
        }
        let padding = usize::try_from(chunk_size & 1).unwrap_or(0);
        offset = data_end
            .checked_add(padding)
            .filter(|end| *end <= riff_end)
            .ok_or("O padding do chunk WebP excede o arquivo.")?;
    }
    Err("O WebP não contém um chunk de resolução reconhecido.".into())
}

fn read_le24(bytes: &[u8]) -> u32 {
    u32::from(bytes[0]) | (u32::from(bytes[1]) << 8) | (u32::from(bytes[2]) << 16)
}

#[cfg(test)]
mod tests {
    use super::measure;

    #[test]
    fn measures_objective_dimensions_from_png_jpeg_and_webp_headers() {
        let mut png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        png.extend_from_slice(&1920u32.to_be_bytes());
        png.extend_from_slice(&1080u32.to_be_bytes());
        let png_measurements = measure("image/png", &png).expect("PNG dimensions");
        assert_eq!(png_measurements.width_pixels, 1920);
        assert_eq!(png_measurements.height_pixels, 1080);
        assert_eq!(png_measurements.pixel_count, 2_073_600);
        assert_eq!(png_measurements.file_size_bytes, png.len() as u64);

        let jpeg = [
            0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x11,
            0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
        ];
        let jpeg_measurements = measure("image/jpeg", &jpeg).expect("JPEG dimensions");
        assert_eq!(
            (
                jpeg_measurements.width_pixels,
                jpeg_measurements.height_pixels
            ),
            (800, 600)
        );

        let mut webp = b"RIFF\x16\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00".to_vec();
        webp.extend_from_slice(&[0; 4]);
        webp.extend_from_slice(&1919u32.to_le_bytes()[..3]);
        webp.extend_from_slice(&1079u32.to_le_bytes()[..3]);
        let webp_measurements = measure("image/webp", &webp).expect("WebP dimensions");
        assert_eq!(
            (
                webp_measurements.width_pixels,
                webp_measurements.height_pixels
            ),
            (1920, 1080)
        );

        let mut webp_vp8 = b"RIFF\x16\x00\x00\x00WEBPVP8 \x0a\x00\x00\x00".to_vec();
        webp_vp8.extend_from_slice(&[0, 0, 0, 0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02]);
        let webp_vp8_measurements =
            measure("image/webp", &webp_vp8).expect("lossy WebP dimensions");
        assert_eq!(
            (
                webp_vp8_measurements.width_pixels,
                webp_vp8_measurements.height_pixels
            ),
            (800, 600)
        );

        let mut webp_vp8l = b"RIFF\x12\x00\x00\x00WEBPVP8L\x05\x00\x00\x00".to_vec();
        webp_vp8l.extend_from_slice(&[0x2f, 0x1f, 0xc3, 0x95, 0x00, 0x00]);
        let webp_vp8l_measurements =
            measure("image/webp", &webp_vp8l).expect("lossless WebP dimensions");
        assert_eq!(
            (
                webp_vp8l_measurements.width_pixels,
                webp_vp8l_measurements.height_pixels
            ),
            (800, 600)
        );
    }

    #[test]
    fn rejects_truncated_headers_and_unsupported_image_formats() {
        assert!(measure("image/png", b"\x89PNG\r\n\x1a\n").is_err());
        assert!(measure("image/jpeg", b"\xff\xd8\xff\xda").is_err());
        assert!(measure("image/webp", b"RIFF\x04\x00\x00\x00WEBP").is_err());
        assert!(measure("image/gif", b"GIF89a").is_err());
    }
}
