use base64::Engine;
use png::{ColorType, Decoder, Encoder};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::Cursor;
use tauri::AppHandle;

const MAX_VIEWS: usize = 10;
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 4096;
const DEFAULT_MAX_WORLD_EXTENT: f64 = 3.0;
const MAX_BASELINE_REPORT_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GenerateRequest {
    operation_id: String,
    item_id: String,
    references: Vec<ViewInput>,
    evaluation_asset_id: String,
    evaluation_perspective: String,
    evaluation_camera: Option<CameraInput>,
    resolution: u16,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewInput {
    asset_id: String,
    perspective: String,
    camera: Option<CameraInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CameraInput {
    projection: Option<String>,
    camera_position: Option<[f64; 3]>,
    camera_orientation_quaternion: Option<[f64; 4]>,
    orthographic_scale: Option<f64>,
    focal_length_mm: Option<f64>,
    sensor_width_mm: Option<f64>,
    principal_point: Option<[f64; 2]>,
    calibration_confidence: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GenerateResult {
    operation_id: String,
    asset: super::project_assets::ProjectAssetSummary,
    report: ReconstructionReport,
    silhouette_comparisons: Vec<SilhouetteComparison>,
    #[cfg(test)]
    #[serde(skip)]
    generated_model_bytes: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SilhouetteComparison {
    asset_id: String,
    independent_holdout: bool,
    silhouette_iou: f64,
    reference_png_data_url: String,
    reconstruction_png_data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReconstructionReport {
    schema: &'static str,
    backend: &'static str,
    training_asset_ids: Vec<String>,
    held_out_asset_id: String,
    held_out_silhouette_iou: f64,
    evaluation_raster_size: [usize; 2],
    world_extents_xyz: [f64; 3],
    dimension_calibration_source: &'static str,
    dimension_views_used: usize,
    training_silhouette_iou_by_asset: Vec<(String, f64)>,
    occupied_voxels: usize,
    resolution_xyz: [usize; 3],
    connected_components: usize,
    vertices: usize,
    triangles: usize,
    boundary_edges: usize,
    non_manifold_edges: usize,
    elapsed_ms: u128,
    estimated_cameras: usize,
    mask_reports: Vec<MaskReport>,
    camera_reports: Vec<CameraReport>,
    #[serde(rename = "baselinePhase2A")]
    baseline_phase_2a: BaselineNote,
    limitations: Vec<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaskReport {
    asset_id: String,
    width: u32,
    height: u32,
    source: &'static str,
    foreground_fraction: f64,
    foreground_bbox_xyxy: [usize; 4],
    foreground_aspect_ratio: f64,
    connected_foreground_components: usize,
    discarded_foreground_fraction: f64,
    touches_image_edge: bool,
    threshold_rgb_delta: Option<u8>,
    warning: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CameraReport {
    asset_id: String,
    projection: &'static str,
    calibration: &'static str,
    position: [f64; 3],
    orientation_quaternion: [f64; 4],
    principal_point: [f64; 2],
    scale_or_focal_length: f64,
    confidence: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BaselineNote {
    training_iou_by_view: serde_json::Value,
    warning: &'static str,
}

fn read_optional_phase2a_baseline(project_root: &std::path::Path) -> serde_json::Value {
    let Ok(project_root) = project_root.canonicalize() else {
        return serde_json::Value::Null;
    };
    let report_path = project_root
        .join("references")
        .join("normandy-4e4k2-visual-hull-poc")
        .join("output")
        .join("poc-report.json");
    let Ok(metadata) = std::fs::symlink_metadata(&report_path) else {
        return serde_json::Value::Null;
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > MAX_BASELINE_REPORT_BYTES
    {
        return serde_json::Value::Null;
    }
    let Ok(report_path) = report_path.canonicalize() else {
        return serde_json::Value::Null;
    };
    if !report_path.starts_with(&project_root) {
        return serde_json::Value::Null;
    }
    std::fs::read_to_string(report_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.get("silhouette_comparison").cloned())
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Clone)]
struct ImageMask {
    width: usize,
    height: usize,
    pixels: Vec<bool>,
    report: MaskReport,
}

#[derive(Clone, Copy)]
struct Camera {
    position: [f64; 3],
    rotation: [f64; 4],
    projection: Projection,
    orthographic_scale: f64,
    focal_length_mm: f64,
    sensor_width_mm: f64,
    principal_point: [f64; 2],
    confidence: f64,
    estimated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Projection {
    Orthographic,
    Perspective,
}

#[derive(Clone, Copy)]
struct ProjectedPoint {
    u: f64,
    v: f64,
    depth: f64,
}

#[derive(Clone, Copy)]
struct Quaternion {
    w: f64,
    x: f64,
    y: f64,
    z: f64,
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_item_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn bounded(value: f64, minimum: f64, maximum: f64) -> bool {
    value.is_finite() && value >= minimum && value <= maximum
}

fn vec_add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn vec_sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn vec_scale(a: [f64; 3], scale: f64) -> [f64; 3] {
    [a[0] * scale, a[1] * scale, a[2] * scale]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn normalize(a: [f64; 3]) -> Option<[f64; 3]> {
    let length = dot(a, a).sqrt();
    (length > 1e-9 && length.is_finite()).then(|| vec_scale(a, 1.0 / length))
}

impl Quaternion {
    fn normalized(values: [f64; 4]) -> Result<Self, String> {
        if !values.iter().all(|value| value.is_finite()) {
            return Err("O quaternion da câmera contém valor não finito.".into());
        }
        let length = values.iter().map(|value| value * value).sum::<f64>().sqrt();
        if !(0.99..=1.01).contains(&length) {
            return Err("O quaternion da câmera precisa estar normalizado.".into());
        }
        Ok(Self {
            w: values[3] / length,
            x: values[0] / length,
            y: values[1] / length,
            z: values[2] / length,
        })
    }

    fn from_basis(right: [f64; 3], up: [f64; 3], back: [f64; 3]) -> [f64; 4] {
        let m00 = right[0];
        let m01 = up[0];
        let m02 = back[0];
        let m10 = right[1];
        let m11 = up[1];
        let m12 = back[1];
        let m20 = right[2];
        let m21 = up[2];
        let m22 = back[2];
        let trace = m00 + m11 + m22;
        let (w, x, y, z) = if trace > 0.0 {
            let s = (trace + 1.0).sqrt() * 2.0;
            (0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s)
        } else if m00 > m11 && m00 > m22 {
            let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
            ((m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s)
        } else if m11 > m22 {
            let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
            ((m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s)
        } else {
            let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
            ((m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s)
        };
        let length = (w * w + x * x + y * y + z * z).sqrt();
        [x / length, y / length, z / length, w / length]
    }

    fn rotate(self, value: [f64; 3]) -> [f64; 3] {
        let q = [self.x, self.y, self.z];
        let t = vec_scale(cross(q, value), 2.0);
        vec_add(value, vec_add(vec_scale(t, self.w), cross(q, t)))
    }

    fn inverse_rotate(self, value: [f64; 3]) -> [f64; 3] {
        Self {
            w: self.w,
            x: -self.x,
            y: -self.y,
            z: -self.z,
        }
        .rotate(value)
    }
}

fn estimate_world_extents(training: &[(ViewInput, ImageMask)]) -> ([f64; 3], &'static str, usize) {
    let mut top = Vec::new(); // ln(X/Y)
    let mut front = Vec::new(); // ln(Y/Z)
    let mut side = Vec::new(); // ln(X/Z)
    for (view, mask) in training {
        if view.camera.is_some() {
            continue;
        }
        if !mask.report.foreground_aspect_ratio.is_finite()
            || mask.report.foreground_aspect_ratio <= 0.0
        {
            continue;
        }
        let ratio = mask.report.foreground_aspect_ratio.ln();
        match view.perspective.as_str() {
            "top" => top.push(ratio),
            "front" | "rear" => front.push(ratio),
            "left_side" | "right_side" => side.push(ratio),
            _ => {}
        }
    }
    let average = |values: &[f64]| {
        (!values.is_empty()).then(|| values.iter().sum::<f64>() / values.len() as f64)
    };
    let a = average(&top);
    let b = average(&front);
    let c = average(&side);
    let views_used = usize::from(a.is_some()) + usize::from(b.is_some()) + usize::from(c.is_some());
    if views_used == 0 {
        return ([1.0; 3], "isotropic_fallback_no_canonical_silhouette", 0);
    }
    let (x, y, z) = match (a, b, c) {
        (Some(a), Some(b), Some(c)) => ((a + c) / 3.0, (b - a) / 3.0, -(b + c) / 3.0),
        (Some(a), Some(b), None) => (a + b, b, 0.0),
        (Some(a), None, Some(c)) => (0.0, -a, -c),
        (None, Some(b), Some(c)) => (c, b, 0.0),
        (Some(a), None, None) => (a / 2.0, -a / 2.0, 0.0),
        (None, Some(b), None) => (0.0, b / 2.0, -b / 2.0),
        (None, None, Some(c)) => (c / 2.0, 0.0, -c / 2.0),
        (None, None, None) => unreachable!(),
    };
    let raw = [x.exp(), y.exp(), z.exp()];
    let max_extent = raw.into_iter().fold(0.0, f64::max).max(1e-6);
    let scale = DEFAULT_MAX_WORLD_EXTENT / max_extent;
    (
        [raw[0] * scale, raw[1] * scale, raw[2] * scale],
        "estimated_from_training_silhouette_aspect_ratios",
        views_used,
    )
}

fn default_camera(
    view: &str,
    width: usize,
    height: usize,
    extents: [f64; 3],
) -> Result<Camera, String> {
    let (position, up) = match view {
        "front" => ([-4.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
        "rear" => ([4.0, 0.0, 0.0], [0.0, 0.0, 1.0]),
        "left_side" => ([0.0, -4.0, 0.0], [0.0, 0.0, 1.0]),
        "right_side" => ([0.0, 4.0, 0.0], [0.0, 0.0, 1.0]),
        // The reference convention places the object's forward (-X) toward image-left.
        "top" => ([0.0, 0.0, 4.0], [0.0, -1.0, 0.0]),
        _ => return Err("A vista precisa ser frontal, traseira, lateral ou superior; perspectivas livres exigem câmera manual.".into()),
    };
    let forward = normalize(vec_scale(position, -1.0))
        .ok_or("Não foi possível estimar a direção da câmera.")?;
    let right =
        normalize(cross(forward, up)).ok_or("A orientação da câmera estimada é degenerada.")?;
    let corrected_up = normalize(cross(right, forward))
        .ok_or("A orientação vertical da câmera estimada é degenerada.")?;
    let back = vec_scale(forward, -1.0);
    let quaternion = Quaternion::from_basis(right, corrected_up, back);
    let world_vertical = match view {
        "front" | "rear" | "left_side" | "right_side" => extents[2],
        _ => extents[1],
    };
    let aspect = width as f64 / height as f64;
    let world_horizontal = match view {
        "front" | "rear" => extents[1],
        "left_side" | "right_side" | "top" => extents[0],
        _ => 0.0,
    };
    let scale = world_vertical.max(world_horizontal / aspect);
    Ok(Camera {
        position,
        rotation: quaternion,
        projection: Projection::Orthographic,
        orthographic_scale: scale,
        focal_length_mm: 50.0,
        sensor_width_mm: 36.0,
        principal_point: [0.5, 0.5],
        confidence: 0.25,
        estimated: true,
    })
}

fn camera_for(
    view: &ViewInput,
    width: usize,
    height: usize,
    extents: [f64; 3],
) -> Result<Camera, String> {
    let Some(input) = view.camera.as_ref() else {
        return default_camera(&view.perspective, width, height, extents);
    };
    let position = input
        .camera_position
        .ok_or("Calibração manual exige posição de câmera [x, y, z].")?;
    let orientation = input
        .camera_orientation_quaternion
        .ok_or("Calibração manual exige quaternion [x, y, z, w].")?;
    if !position
        .iter()
        .all(|value| bounded(*value, -1000.0, 1000.0))
    {
        return Err("A posição da câmera excede os limites permitidos.".into());
    }
    Quaternion::normalized(orientation)?;
    let principal_point = input.principal_point.unwrap_or([0.5, 0.5]);
    if !principal_point
        .iter()
        .all(|value| bounded(*value, 0.0, 1.0))
    {
        return Err("O ponto principal deve estar no intervalo normalizado 0–1.".into());
    }
    let confidence = input.calibration_confidence.unwrap_or(0.75);
    if !bounded(confidence, 0.0, 1.0) {
        return Err("A confiança da calibração deve estar entre 0 e 1.".into());
    }
    let projection = match input.projection.as_deref().unwrap_or("orthographic") {
        "orthographic" => Projection::Orthographic,
        "perspective" => Projection::Perspective,
        _ => return Err("Projeção deve ser orthographic ou perspective.".into()),
    };
    let scale = input.orthographic_scale.unwrap_or(2.0);
    let focal = input.focal_length_mm.unwrap_or(50.0);
    let sensor = input.sensor_width_mm.unwrap_or(36.0);
    if projection == Projection::Orthographic && !bounded(scale, 0.01, 10_000.0) {
        return Err("A escala ortográfica deve ser positiva e limitada.".into());
    }
    if projection == Projection::Perspective
        && (!bounded(focal, 1.0, 2000.0) || !bounded(sensor, 1.0, 200.0))
    {
        return Err(
            "A câmera perspectiva exige focal e sensor dentro dos limites suportados.".into(),
        );
    }
    Ok(Camera {
        position,
        rotation: orientation,
        projection,
        orthographic_scale: scale,
        focal_length_mm: focal,
        sensor_width_mm: sensor,
        principal_point,
        confidence,
        estimated: false,
    })
}

fn decode_png_mask(asset_id: &str, bytes: &[u8]) -> Result<ImageMask, String> {
    if bytes.len() > MAX_IMAGE_BYTES || bytes.len() < 8 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
    {
        return Err("Visual Hull experimental requer referência PNG válida (até 5 MiB). Exporte JPEG/WebP como PNG antes de usar este backend.".into());
    }
    let mut decoder = Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|_| "Não foi possível decodificar uma referência PNG.")?;
    let info = reader.info();
    let width = info.width as usize;
    let height = info.height as usize;
    if width == 0
        || height == 0
        || width > MAX_IMAGE_DIMENSION as usize
        || height > MAX_IMAGE_DIMENSION as usize
    {
        return Err("Dimensões da imagem excedem o limite 4096×4096.".into());
    }
    let output_size = reader
        .output_buffer_size()
        .ok_or("O tamanho descomprimido da imagem excede os limites.")?;
    if output_size > MAX_IMAGE_BYTES * 8 {
        return Err("Imagem PNG descomprimida excede o limite temporário.".into());
    }
    let mut decoded = vec![0; output_size];
    let frame = reader
        .next_frame(&mut decoded)
        .map_err(|_| "Os pixels da referência PNG estão malformados.")?;
    let decoded = &decoded[..frame.buffer_size()];
    let color = frame.color_type;
    let channels = match color {
        ColorType::Grayscale => 1,
        ColorType::Rgb => 3,
        ColorType::GrayscaleAlpha => 2,
        ColorType::Rgba => 4,
        ColorType::Indexed => {
            return Err("PNG indexado não pôde ser expandido para pixels RGB.".into())
        }
    };
    if decoded.len() != width * height * channels {
        return Err("Dimensões de pixel PNG inconsistentes.".into());
    }
    let rgba = decoded
        .chunks_exact(channels)
        .map(|pixel| match color {
            ColorType::Grayscale => [pixel[0], pixel[0], pixel[0], 255],
            ColorType::Rgb => [pixel[0], pixel[1], pixel[2], 255],
            ColorType::GrayscaleAlpha => [pixel[0], pixel[0], pixel[0], pixel[1]],
            ColorType::Rgba => [pixel[0], pixel[1], pixel[2], pixel[3]],
            ColorType::Indexed => [0, 0, 0, 255],
        })
        .collect::<Vec<_>>();
    let alpha_is_mask = rgba.iter().any(|pixel| pixel[3] < 250);
    let mut mask = if alpha_is_mask {
        rgba.iter().map(|pixel| pixel[3] > 127).collect::<Vec<_>>()
    } else {
        let mut border = Vec::with_capacity(2 * (width + height));
        for x in 0..width {
            border.push(rgba[x]);
            border.push(rgba[(height - 1) * width + x]);
        }
        for y in 0..height {
            border.push(rgba[y * width]);
            border.push(rgba[y * width + width - 1]);
        }
        let mut background = [0u8; 3];
        for channel in 0..3 {
            let mut values = border
                .iter()
                .map(|pixel| pixel[channel])
                .collect::<Vec<_>>();
            values.sort_unstable();
            background[channel] = values[values.len() / 2];
        }
        rgba.iter()
            .map(|pixel| (0..3).any(|channel| pixel[channel].abs_diff(background[channel]) > 18))
            .collect()
    };
    if !alpha_is_mask {
        close_mask(&mut mask, width, height);
        fill_holes(&mut mask, width, height);
    }
    let (component_count, discarded_fraction) =
        retain_largest_component(&mut mask, width, height, alpha_is_mask);
    if !alpha_is_mask && discarded_fraction > 0.03 {
        return Err(format!("A máscara automática descartaria {:.1}% de componentes separados em {}. Forneça PNG com alpha/máscara revisada; nenhum componente foi usado silenciosamente.", discarded_fraction * 100.0, &asset_id[..12]));
    }
    let foreground = mask.iter().filter(|pixel| **pixel).count();
    let fraction = foreground as f64 / (width * height) as f64;
    if fraction < 0.002 || fraction > 0.98 {
        return Err(format!("A máscara da referência {} parece vazia ou cobre quase todo o quadro ({fraction:.3}). Revise a transparência/fundo antes de continuar.", &asset_id[..12]));
    }
    let mut min_x = width;
    let mut min_y = height;
    let mut max_x = 0usize;
    let mut max_y = 0usize;
    for y in 0..height {
        for x in 0..width {
            if mask[y * width + x] {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x + 1);
                max_y = max_y.max(y + 1);
            }
        }
    }
    let bbox_width = max_x.saturating_sub(min_x).max(1);
    let bbox_height = max_y.saturating_sub(min_y).max(1);
    let touches_edge = (0..width).any(|x| mask[x] || mask[(height - 1) * width + x])
        || (0..height).any(|y| mask[y * width] || mask[y * width + width - 1]);
    let warning = touches_edge.then_some("silhouette_touches_image_border_check_for_cutoff");
    Ok(ImageMask {
        width,
        height,
        pixels: mask,
        report: MaskReport {
            asset_id: asset_id.into(),
            width: width as u32,
            height: height as u32,
            source: if alpha_is_mask {
                "png_alpha_mask"
            } else {
                "border_color_threshold"
            },
            foreground_fraction: fraction,
            connected_foreground_components: component_count,
            foreground_bbox_xyxy: [min_x, min_y, max_x, max_y],
            foreground_aspect_ratio: bbox_width as f64 / bbox_height as f64,
            discarded_foreground_fraction: if alpha_is_mask {
                0.0
            } else {
                discarded_fraction
            },
            touches_image_edge: touches_edge,
            threshold_rgb_delta: (!alpha_is_mask).then_some(18),
            warning,
        },
    })
}

fn close_mask(mask: &mut [bool], width: usize, height: usize) {
    let mut dilated = vec![false; mask.len()];
    for y in 0..height {
        for x in 0..width {
            if !mask[y * width + x] {
                continue;
            }
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx >= 0 && ny >= 0 && nx < width as isize && ny < height as isize {
                        dilated[ny as usize * width + nx as usize] = true;
                    }
                }
            }
        }
    }
    for y in 0..height {
        for x in 0..width {
            let mut all = true;
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx < 0
                        || ny < 0
                        || nx >= width as isize
                        || ny >= height as isize
                        || !dilated[ny as usize * width + nx as usize]
                    {
                        all = false;
                    }
                }
            }
            mask[y * width + x] = all;
        }
    }
}

fn fill_holes(mask: &mut [bool], width: usize, height: usize) {
    let mut outside = vec![false; mask.len()];
    let mut queue = VecDeque::new();
    for x in 0..width {
        for y in [0, height - 1] {
            let index = y * width + x;
            if !mask[index] && !outside[index] {
                outside[index] = true;
                queue.push_back(index);
            }
        }
    }
    for y in 0..height {
        for x in [0, width - 1] {
            let index = y * width + x;
            if !mask[index] && !outside[index] {
                outside[index] = true;
                queue.push_back(index);
            }
        }
    }
    while let Some(index) = queue.pop_front() {
        let x = index % width;
        let y = index / width;
        for (nx, ny) in [
            (x.wrapping_sub(1), y),
            (x + 1, y),
            (x, y.wrapping_sub(1)),
            (x, y + 1),
        ] {
            if nx < width && ny < height {
                let next = ny * width + nx;
                if !mask[next] && !outside[next] {
                    outside[next] = true;
                    queue.push_back(next);
                }
            }
        }
    }
    for index in 0..mask.len() {
        mask[index] |= !outside[index];
    }
}

fn retain_largest_component(
    mask: &mut [bool],
    width: usize,
    height: usize,
    preserve_components: bool,
) -> (usize, f64) {
    let mut labels = vec![0u32; mask.len()];
    let mut sizes = vec![0usize];
    let mut next_label = 0u32;
    for start in 0..mask.len() {
        if !mask[start] || labels[start] != 0 {
            continue;
        }
        next_label += 1;
        sizes.push(0);
        let mut queue = VecDeque::from([start]);
        labels[start] = next_label;
        while let Some(index) = queue.pop_front() {
            sizes[next_label as usize] += 1;
            let x = index % width;
            let y = index / width;
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx >= 0 && ny >= 0 && nx < width as isize && ny < height as isize {
                        let n = ny as usize * width + nx as usize;
                        if mask[n] && labels[n] == 0 {
                            labels[n] = next_label;
                            queue.push_back(n);
                        }
                    }
                }
            }
        }
    }
    let largest = sizes.iter().skip(1).copied().max().unwrap_or(0);
    let component_count = sizes.len().saturating_sub(1);
    let total = sizes.iter().skip(1).sum::<usize>().max(1);
    let discarded = if preserve_components {
        0.0
    } else {
        (total - largest) as f64 / total as f64
    };
    if !preserve_components {
        let largest_label = sizes
            .iter()
            .enumerate()
            .skip(1)
            .max_by_key(|(_, size)| *size)
            .map(|(label, _)| label)
            .unwrap_or(0) as u32;
        for (index, pixel) in mask.iter_mut().enumerate() {
            *pixel = labels[index] == largest_label && largest_label != 0;
        }
    }
    (component_count, discarded)
}

fn project(camera: Camera, point: [f64; 3], width: usize, height: usize) -> Option<ProjectedPoint> {
    let q = Quaternion::normalized(camera.rotation).ok()?;
    let local = q.inverse_rotate(vec_sub(point, camera.position));
    let aspect = width as f64 / height as f64;
    let (u, v, depth) = match camera.projection {
        Projection::Orthographic => {
            let scale_x = camera.orthographic_scale * aspect;
            (
                camera.principal_point[0] + local[0] / scale_x,
                camera.principal_point[1] - local[1] / camera.orthographic_scale,
                -local[2],
            )
        }
        Projection::Perspective => {
            let depth = -local[2];
            if depth <= 1e-6 {
                return None;
            }
            let focal_pixels = camera.focal_length_mm / camera.sensor_width_mm * width as f64;
            (
                camera.principal_point[0] + local[0] * focal_pixels / depth / width as f64,
                camera.principal_point[1] - local[1] * focal_pixels / depth / height as f64,
                depth,
            )
        }
    };
    (u >= 0.0 && u < 1.0 && v >= 0.0 && v < 1.0).then_some(ProjectedPoint { u, v, depth })
}

fn mask_contains(mask: &ImageMask, point: ProjectedPoint) -> bool {
    let x = (point.u * mask.width as f64).floor() as usize;
    let y = (point.v * mask.height as f64).floor() as usize;
    point.depth > 0.0 && x < mask.width && y < mask.height && mask.pixels[y * mask.width + x]
}

fn downsample_mask(mask: &ImageMask, width: usize, height: usize) -> Vec<bool> {
    let mut resized = vec![false; width * height];
    for y in 0..height {
        for x in 0..width {
            let x0 = x * mask.width / width;
            let x1 = ((x + 1) * mask.width / width).max(x0 + 1).min(mask.width);
            let y0 = y * mask.height / height;
            let y1 = ((y + 1) * mask.height / height)
                .max(y0 + 1)
                .min(mask.height);
            let total = (x1 - x0) * (y1 - y0);
            let foreground = (y0..y1)
                .flat_map(|row| (x0..x1).map(move |column| row * mask.width + column))
                .filter(|index| mask.pixels[*index])
                .count();
            resized[y * width + x] = foreground * 2 >= total;
        }
    }
    resized
}

fn render_volume_silhouette(
    volume: &[bool],
    dims: [usize; 3],
    extents: [f64; 3],
    camera: Camera,
    width: usize,
    height: usize,
) -> Vec<bool> {
    let [nx, ny, nz] = dims;
    let mut rendered = vec![false; width * height];
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                if !volume[z * nx * ny + y * nx + x] {
                    continue;
                }
                let point = [
                    (x as f64 + 0.5) / nx as f64 * extents[0] - extents[0] * 0.5,
                    (y as f64 + 0.5) / ny as f64 * extents[1] - extents[1] * 0.5,
                    (z as f64 + 0.5) / nz as f64 * extents[2] - extents[2] * 0.5,
                ];
                if let Some(point) = project(camera, point, width, height) {
                    let index = (point.v * height as f64).floor() as usize * width
                        + (point.u * width as f64).floor() as usize;
                    if index < rendered.len() {
                        rendered[index] = true;
                    }
                }
            }
        }
    }
    dilate_2d(&mut rendered, width, height);
    rendered
}

fn silhouette_iou(predicted: &[bool], target: &[bool]) -> f64 {
    let intersection = predicted
        .iter()
        .zip(target)
        .filter(|(left, right)| **left && **right)
        .count();
    let union = predicted
        .iter()
        .zip(target)
        .filter(|(left, right)| **left || **right)
        .count();
    intersection as f64 / union.max(1) as f64
}

fn mask_png_data_url(mask: &[bool], width: usize, height: usize) -> Result<String, String> {
    let mut bytes = Vec::new();
    {
        let mut encoder = Encoder::new(&mut bytes, width as u32, height as u32);
        encoder.set_color(ColorType::Grayscale);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|_| "Não foi possível criar a imagem de comparação das silhuetas.")?;
        let pixels = mask
            .iter()
            .map(|value| if *value { 255 } else { 0 })
            .collect::<Vec<_>>();
        writer
            .write_image_data(&pixels)
            .map_err(|_| "Não foi possível codificar a comparação das silhuetas.")?;
    }
    Ok(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn make_glb(
    volume: &[bool],
    dims: [usize; 3],
    extents: [f64; 3],
    report_json: &serde_json::Value,
) -> Result<(Vec<u8>, usize, usize, usize, usize), String> {
    let [nx, ny, nz] = dims;
    let occupied = |x: isize, y: isize, z: isize| -> bool {
        x >= 0
            && y >= 0
            && z >= 0
            && x < nx as isize
            && y < ny as isize
            && z < nz as isize
            && volume[z as usize * nx * ny + y as usize * nx + x as usize]
    };
    let mut positions: Vec<f32> = Vec::new();
    let mut normals_accum: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut vertex_ids = std::collections::HashMap::<[usize; 3], u32>::new();
    let faces: [([isize; 3], [[usize; 3]; 4], [f32; 3]); 6] = [
        (
            [-1, 0, 0],
            [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
            [-1., 0., 0.],
        ),
        (
            [1, 0, 0],
            [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
            [1., 0., 0.],
        ),
        (
            [0, -1, 0],
            [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
            [0., -1., 0.],
        ),
        (
            [0, 1, 0],
            [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
            [0., 1., 0.],
        ),
        (
            [0, 0, -1],
            [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
            [0., 0., -1.],
        ),
        (
            [0, 0, 1],
            [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
            [0., 0., 1.],
        ),
    ];
    let mut vertex_min = [f32::INFINITY; 3];
    let mut vertex_max = [f32::NEG_INFINITY; 3];
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                if !occupied(x as isize, y as isize, z as isize) {
                    continue;
                }
                for (neighbor, corners, normal) in faces {
                    if occupied(
                        x as isize + neighbor[0],
                        y as isize + neighbor[1],
                        z as isize + neighbor[2],
                    ) {
                        continue;
                    }
                    let mut face_vertices = [0u32; 4];
                    for (corner_index, corner) in corners.into_iter().enumerate() {
                        let grid_point = [x + corner[0], y + corner[1], z + corner[2]];
                        let vertex_id = if let Some(vertex_id) = vertex_ids.get(&grid_point) {
                            *vertex_id
                        } else {
                            let vertex_id = (positions.len() / 3) as u32;
                            vertex_ids.insert(grid_point, vertex_id);
                            let point = [
                                (grid_point[0] as f64 / nx as f64 - 0.5) * extents[0],
                                (grid_point[1] as f64 / ny as f64 - 0.5) * extents[1],
                                (grid_point[2] as f64 / nz as f64 - 0.5) * extents[2],
                            ];
                            for axis in 0..3 {
                                let value = point[axis] as f32;
                                positions.push(value);
                                vertex_min[axis] = vertex_min[axis].min(value);
                                vertex_max[axis] = vertex_max[axis].max(value);
                            }
                            normals_accum.push([0.0; 3]);
                            vertex_id
                        };
                        face_vertices[corner_index] = vertex_id;
                        for axis in 0..3 {
                            normals_accum[vertex_id as usize][axis] += normal[axis];
                        }
                    }
                    indices.extend_from_slice(&[
                        face_vertices[0],
                        face_vertices[1],
                        face_vertices[2],
                        face_vertices[0],
                        face_vertices[2],
                        face_vertices[3],
                    ]);
                }
            }
        }
    }
    if indices.is_empty() {
        return Err("A interseção de silhuetas não contém volume 3D.".into());
    }
    let vertex_count = positions.len() / 3;
    let triangle_count = indices.len() / 3;
    let normals = normals_accum
        .into_iter()
        .map(|normal| {
            let length = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2])
                .sqrt()
                .max(1e-12);
            [normal[0] / length, normal[1] / length, normal[2] / length]
        })
        .collect::<Vec<_>>();
    let mut edge_uses = std::collections::HashMap::<(u32, u32), (usize, isize)>::new();
    for triangle in indices.chunks_exact(3) {
        for (start, end) in [
            (triangle[0], triangle[1]),
            (triangle[1], triangle[2]),
            (triangle[2], triangle[0]),
        ] {
            let edge = (start.min(end), start.max(end));
            let usage = edge_uses.entry(edge).or_insert((0, 0));
            usage.0 += 1;
            usage.1 += if start < end { 1 } else { -1 };
        }
    }
    let boundary_edges = edge_uses.values().filter(|(uses, _)| *uses == 1).count();
    let non_manifold_edges = edge_uses
        .values()
        .filter(|(uses, direction)| *uses != 2 || *direction != 0)
        .count();
    let mut bin = Vec::with_capacity(positions.len() * 4 + normals.len() * 12 + indices.len() * 4);
    for value in &positions {
        bin.extend_from_slice(&value.to_le_bytes());
    }
    let normal_offset = bin.len();
    for normal in &normals {
        for value in normal {
            bin.extend_from_slice(&value.to_le_bytes());
        }
    }
    let index_offset = bin.len();
    for value in &indices {
        bin.extend_from_slice(&value.to_le_bytes());
    }
    while bin.len() % 4 != 0 {
        bin.push(0);
    }
    let json = serde_json::json!({
        "asset": {"version":"2.0","generator":"Normandy Visual Hull CPU Experimental"},
        "scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0,"name":"Visual Hull CPU — Experimental"}],
        "meshes":[{"name":"Visual Hull CPU — Experimental","primitives":[{"attributes":{"POSITION":0,"NORMAL":1},"indices":2,"mode":4}]}],
        "buffers":[{"byteLength":bin.len()}],
        "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":normal_offset,"target":34962},{"buffer":0,"byteOffset":normal_offset,"byteLength":index_offset-normal_offset,"target":34962},{"buffer":0,"byteOffset":index_offset,"byteLength":indices.len()*4,"target":34963}],
        "accessors":[{"bufferView":0,"componentType":5126,"count":vertex_count,"type":"VEC3","min":vertex_min,"max":vertex_max},{"bufferView":1,"componentType":5126,"count":vertex_count,"type":"VEC3"},{"bufferView":2,"componentType":5125,"count":indices.len(),"type":"SCALAR"}],
        "extras": report_json,
    });
    let mut json_bytes = serde_json::to_vec(&json)
        .map_err(|_| "Não foi possível serializar os parâmetros da reconstrução.")?;
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    let total = 12usize
        .checked_add(8 + json_bytes.len())
        .and_then(|size| size.checked_add(8 + bin.len()))
        .ok_or("GLB excedeu o limite de tamanho.")?;
    if total > 32 * 1024 * 1024 {
        return Err("A malha excedeu o limite de 32 MiB para um Asset do Estúdio.".into());
    }
    let mut glb = Vec::with_capacity(total);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2u32.to_le_bytes());
    glb.extend_from_slice(&(total as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4e4f534au32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004e4942u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    Ok((
        glb,
        vertex_count,
        triangle_count,
        boundary_edges,
        non_manifold_edges,
    ))
}

fn perform_reconstruction<R: tauri::Runtime>(
    request: GenerateRequest,
    app: AppHandle<R>,
) -> Result<GenerateResult, String> {
    let started = std::time::Instant::now();
    if !super::studio3d_generation::safe_operation_id(&request.operation_id)
        || !valid_item_id(&request.item_id)
        || request.references.len() < 3
        || request.references.len() > MAX_VIEWS
        || !valid_hash(&request.evaluation_asset_id)
        || !(32..=128).contains(&request.resolution)
    {
        return Err("O Visual Hull exige UUID válido, 3–10 vistas de treino, uma vista reservada e resolução 32–128.".into());
    }
    let mut ids = std::collections::HashSet::new();
    for view in &request.references {
        if !valid_hash(&view.asset_id)
            || !ids.insert(view.asset_id.to_ascii_lowercase())
            || !matches!(
                view.perspective.as_str(),
                "front"
                    | "rear"
                    | "left_side"
                    | "right_side"
                    | "top"
                    | "bottom"
                    | "front_left_diagonal"
                    | "front_right_diagonal"
                    | "rear_left_diagonal"
                    | "rear_right_diagonal"
                    | "free_perspective"
                    | "three_quarter"
                    | "side"
            )
        {
            return Err(
                "As vistas selecionadas contêm Asset ID repetido ou perspectiva não reconhecida."
                    .into(),
            );
        }
        if let Some(camera) = &view.camera {
            if camera.camera_position.is_none() || camera.camera_orientation_quaternion.is_none() {
                return Err("Uma calibração manual precisa conter posição e quaternion; remova o parcial ou complete ambos.".into());
            }
        } else if !matches!(
            view.perspective.as_str(),
            "front" | "rear" | "left_side" | "right_side" | "top"
        ) {
            return Err("Perspectiva livre/diagonal exige calibração manual; a classificação visual não basta.".into());
        }
    }
    if ids.contains(&request.evaluation_asset_id.to_ascii_lowercase()) {
        return Err("A vista de avaliação precisa estar fora do conjunto usado para reconstruir a geometria.".into());
    }
    let evaluation_reference = super::project_assets::read_personal_image_for_studio3d(
        &app,
        &request.evaluation_asset_id,
    )?;
    let eval_project = evaluation_reference.0.project_id.clone();
    let eval_mask = decode_png_mask(&request.evaluation_asset_id, &evaluation_reference.1)?;
    let eval_view = ViewInput {
        asset_id: request.evaluation_asset_id.clone(),
        perspective: request.evaluation_perspective.clone(),
        camera: request.evaluation_camera,
    };
    let mut training_inputs = Vec::with_capacity(request.references.len());
    for view in &request.references {
        let (asset, bytes) =
            super::project_assets::read_personal_image_for_studio3d(&app, &view.asset_id)?;
        if asset.project_id != eval_project {
            return Err(
                "As vistas de treino e avaliação pertencem a escopos de Asset diferentes.".into(),
            );
        }
        training_inputs.push((view.clone(), decode_png_mask(&view.asset_id, &bytes)?));
    }
    let (world_extents, dimension_calibration_source, dimension_views_used) =
        estimate_world_extents(&training_inputs);
    let eval_camera = camera_for(&eval_view, eval_mask.width, eval_mask.height, world_extents)?;
    let mut training = Vec::with_capacity(request.references.len());
    let mut mask_reports = vec![eval_mask.report.clone()];
    let mut camera_reports = Vec::new();
    let mut estimated_cameras = 0;
    for (view, mask) in training_inputs {
        let camera = camera_for(&view, mask.width, mask.height, world_extents)?;
        if camera.estimated {
            estimated_cameras += 1;
        }
        camera_reports.push(CameraReport {
            asset_id: view.asset_id.clone(),
            projection: if camera.projection == Projection::Orthographic {
                "orthographic"
            } else {
                "perspective"
            },
            calibration: if camera.estimated {
                "estimated_canonical"
            } else {
                "user_supplied"
            },
            position: camera.position,
            orientation_quaternion: camera.rotation,
            principal_point: camera.principal_point,
            scale_or_focal_length: if camera.projection == Projection::Orthographic {
                camera.orthographic_scale
            } else {
                camera.focal_length_mm
            },
            confidence: camera.confidence,
        });
        mask_reports.push(mask.report.clone());
        training.push((mask, camera));
    }
    if eval_camera.estimated {
        estimated_cameras += 1;
    }
    camera_reports.push(CameraReport {
        asset_id: request.evaluation_asset_id.clone(),
        projection: if eval_camera.projection == Projection::Orthographic {
            "orthographic"
        } else {
            "perspective"
        },
        calibration: if eval_camera.estimated {
            "estimated_canonical"
        } else {
            "user_supplied"
        },
        position: eval_camera.position,
        orientation_quaternion: eval_camera.rotation,
        principal_point: eval_camera.principal_point,
        scale_or_focal_length: if eval_camera.projection == Projection::Orthographic {
            eval_camera.orthographic_scale
        } else {
            eval_camera.focal_length_mm
        },
        confidence: eval_camera.confidence,
    });
    let resolution = request.resolution as usize;
    let dims = [
        resolution,
        (resolution as f64 * world_extents[1] / world_extents[0])
            .round()
            .max(16.0) as usize,
        (resolution as f64 * world_extents[2] / world_extents[0])
            .round()
            .max(16.0) as usize,
    ];
    let [nx, ny, nz] = dims;
    let voxel_count = nx
        .checked_mul(ny)
        .and_then(|size| size.checked_mul(nz))
        .ok_or("A resolução volumétrica excede os limites inteiros.")?;
    let mut volume = vec![true; voxel_count];
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let index = z * nx * ny + y * nx + x;
                let point = [
                    (x as f64 + 0.5) / nx as f64 * world_extents[0] - world_extents[0] * 0.5,
                    (y as f64 + 0.5) / ny as f64 * world_extents[1] - world_extents[1] * 0.5,
                    (z as f64 + 0.5) / nz as f64 * world_extents[2] - world_extents[2] * 0.5,
                ];
                for (mask, camera) in &training {
                    if !project(*camera, point, mask.width, mask.height)
                        .is_some_and(|projection| mask_contains(mask, projection))
                    {
                        volume[index] = false;
                        break;
                    }
                }
            }
        }
    }
    let occupied_voxels = volume.iter().filter(|occupied| **occupied).count();
    if occupied_voxels == 0 {
        return Err(
            "A interseção ficou vazia. Verifique enquadramento, escala, orientação e máscaras."
                .into(),
        );
    }
    let evaluation_height = nz.max(16);
    let evaluation_width = ((evaluation_height as f64 * eval_mask.width as f64
        / eval_mask.height as f64)
        .round() as usize)
        .max(16);
    let evaluation_target = downsample_mask(&eval_mask, evaluation_width, evaluation_height);
    let evaluation_prediction = render_volume_silhouette(
        &volume,
        dims,
        world_extents,
        eval_camera,
        evaluation_width,
        evaluation_height,
    );
    let holdout_iou = silhouette_iou(&evaluation_prediction, &evaluation_target);
    let mut silhouette_comparisons = vec![SilhouetteComparison {
        asset_id: request.evaluation_asset_id.clone(),
        independent_holdout: true,
        silhouette_iou: holdout_iou,
        reference_png_data_url: mask_png_data_url(
            &evaluation_target,
            evaluation_width,
            evaluation_height,
        )?,
        reconstruction_png_data_url: mask_png_data_url(
            &evaluation_prediction,
            evaluation_width,
            evaluation_height,
        )?,
    }];
    let components = count_volume_components(&volume, dims);
    let mut training_iou = Vec::with_capacity(training.len());
    for (mask, camera) in &training {
        let render_height = nz.max(16);
        let render_width = ((render_height as f64 * mask.width as f64 / mask.height as f64).round()
            as usize)
            .max(16);
        let predicted = render_volume_silhouette(
            &volume,
            dims,
            world_extents,
            *camera,
            render_width,
            render_height,
        );
        let target = downsample_mask(mask, render_width, render_height);
        let iou = silhouette_iou(&predicted, &target);
        training_iou.push((mask.report.asset_id.clone(), iou));
        silhouette_comparisons.push(SilhouetteComparison {
            asset_id: mask.report.asset_id.clone(),
            independent_holdout: false,
            silhouette_iou: iou,
            reference_png_data_url: mask_png_data_url(&target, render_width, render_height)?,
            reconstruction_png_data_url: mask_png_data_url(
                &predicted,
                render_width,
                render_height,
            )?,
        });
    }
    let baseline_metrics = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(read_optional_phase2a_baseline)
        .unwrap_or(serde_json::Value::Null);
    let report = ReconstructionReport {
        schema: "normandy.studio3d.visual-hull-report.v1", backend: "visual_hull_cpu_experimental",
        training_asset_ids: request.references.iter().map(|view| view.asset_id.clone()).collect(), held_out_asset_id: request.evaluation_asset_id.clone(),
        held_out_silhouette_iou: holdout_iou, evaluation_raster_size: [evaluation_width, evaluation_height], training_silhouette_iou_by_asset: training_iou,
        occupied_voxels, resolution_xyz: dims, world_extents_xyz: world_extents,
        dimension_calibration_source, dimension_views_used, connected_components: components,
        vertices: 0, triangles: 0, boundary_edges: 0, non_manifold_edges: 0,
        elapsed_ms: started.elapsed().as_millis(), estimated_cameras,
        mask_reports, camera_reports, baseline_phase_2a: BaselineNote { training_iou_by_view: baseline_metrics,
            warning: "Fase 2A used five views for construction; its IoU is not an independent hold-out and is not directly comparable to this held-out score." },
        limitations: vec!["Silhueta externa não revela cavidades, entradas de ar, grades, janelas ou detalhes internos sem diferença de contorno.",
            "Componentes em contato ou sobrepostos podem ser fundidos; não há separação semântica nesta fase.",
            "A calibração canônica é uma estimativa; câmeras manuais precisam de posição, quaternion e escala/focal reais.",
            "A vista de avaliação é projetada pela ocupação voxelizada e a pontuação é somente silhueta, não geometria 3D independente.",
            "Este resultado é um envelope experimental, não malha pronta para jogos."],
    };
    let (_, vertex_count, triangle_count, boundary_edges, non_manifold_edges) =
        make_glb(&volume, dims, world_extents, &serde_json::Value::Null)?;
    let mut report = report;
    report.vertices = vertex_count;
    report.triangles = triangle_count;
    report.boundary_edges = boundary_edges;
    report.non_manifold_edges = non_manifold_edges;
    report.elapsed_ms = started.elapsed().as_millis();
    let report_value = serde_json::to_value(&report)
        .map_err(|_| "Não foi possível serializar o relatório experimental.")?;
    let (glb, _, _, _, _) = make_glb(&volume, dims, world_extents, &report_value)?;
    let glb_geometry = super::studio3d_generation::validate_glb_geometry(&glb)?;
    if glb_geometry.vertices != report.vertices as u64
        || glb_geometry.triangles != report.triangles as u64
    {
        return Err("A validação independente do GLB divergiu das métricas do exportador.".into());
    }
    #[cfg(test)]
    let generated_model_bytes = glb.clone();
    let asset = super::project_assets::import_generated_studio3d_model(
        &app,
        format!("visual-hull-{}.glb", request.operation_id),
        glb,
    )?;
    Ok(GenerateResult {
        operation_id: request.operation_id,
        asset,
        report,
        silhouette_comparisons,
        #[cfg(test)]
        generated_model_bytes,
    })
}

fn dilate_2d(mask: &mut [bool], width: usize, height: usize) {
    let source = mask.to_vec();
    for y in 0..height {
        for x in 0..width {
            if !source[y * width + x] {
                continue;
            }
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx >= 0 && ny >= 0 && nx < width as isize && ny < height as isize {
                        mask[ny as usize * width + nx as usize] = true;
                    }
                }
            }
        }
    }
}

fn count_volume_components(volume: &[bool], dims: [usize; 3]) -> usize {
    let [nx, ny, nz] = dims;
    let mut visited = vec![false; volume.len()];
    let mut count = 0;
    for start in 0..volume.len() {
        if !volume[start] || visited[start] {
            continue;
        }
        count += 1;
        visited[start] = true;
        let mut queue = VecDeque::from([start]);
        while let Some(index) = queue.pop_front() {
            let x = index % nx;
            let y = (index / nx) % ny;
            let z = index / (nx * ny);
            for (dx, dy, dz) in [
                (1isize, 0, 0),
                (-1, 0, 0),
                (0, 1, 0),
                (0, -1, 0),
                (0, 0, 1),
                (0, 0, -1),
            ] {
                let xx = x as isize + dx;
                let yy = y as isize + dy;
                let zz = z as isize + dz;
                if xx >= 0
                    && yy >= 0
                    && zz >= 0
                    && xx < nx as isize
                    && yy < ny as isize
                    && zz < nz as isize
                {
                    let next = zz as usize * nx * ny + yy as usize * nx + xx as usize;
                    if volume[next] && !visited[next] {
                        visited[next] = true;
                        queue.push_back(next);
                    }
                }
            }
        }
    }
    count
}

#[tauri::command]
pub(super) async fn studio3d_visual_hull_generate(
    request: GenerateRequest,
    app: AppHandle,
) -> Result<GenerateResult, String> {
    tauri::async_runtime::spawn_blocking(move || perform_reconstruction(request, app))
        .await
        .map_err(|_| "A tarefa Visual Hull foi interrompida inesperadamente.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_canonical_cameras_are_normalized_and_distinct() {
        for view in ["front", "rear", "left_side", "right_side", "top"] {
            let camera = default_camera(view, 400, 300, [3.0, 1.53, 1.15]).unwrap();
            let quaternion = Quaternion::normalized(camera.rotation).unwrap();
            assert!(
                (quaternion.w.powi(2)
                    + quaternion.x.powi(2)
                    + quaternion.y.powi(2)
                    + quaternion.z.powi(2)
                    - 1.0)
                    .abs()
                    < 1e-9
            );
            assert!(project(camera, [0.0, 0.0, 0.0], 400, 300).is_some());
        }
        assert!(default_camera("free_perspective", 400, 300, [3.0, 1.53, 1.15]).is_err());
    }

    #[test]
    fn missing_phase2a_reference_report_does_not_invent_baseline_metrics() {
        assert_eq!(
            read_optional_phase2a_baseline(std::path::Path::new(
                "missing-project-root-for-visual-hull-test",
            )),
            serde_json::Value::Null,
        );
    }

    #[test]
    fn manual_perspective_camera_uses_saved_pose_lens_and_projection() {
        let view = ViewInput {
            asset_id: "a".repeat(64),
            perspective: "free_perspective".into(),
            camera: Some(CameraInput {
                projection: Some("perspective".into()),
                camera_position: Some([0.0, 0.0, 4.0]),
                camera_orientation_quaternion: Some([0.0, 0.0, 0.0, 1.0]),
                orthographic_scale: None,
                focal_length_mm: Some(50.0),
                sensor_width_mm: Some(36.0),
                principal_point: Some([0.5, 0.5]),
                calibration_confidence: Some(0.9),
            }),
        };
        let camera = camera_for(&view, 400, 300, [3.0, 1.5, 1.0]).unwrap();
        assert!(!camera.estimated);
        assert_eq!(camera.projection, Projection::Perspective);
        assert_eq!(
            project(camera, [0.0, 0.0, 0.0], 400, 300).unwrap().depth,
            4.0
        );
        assert_eq!(camera.confidence, 0.9);
    }

    #[test]
    fn transparent_png_masks_are_used_without_border_threshold() {
        let mut bytes = Vec::new();
        {
            let mut encoder = Encoder::new(&mut bytes, 8, 8);
            encoder.set_color(ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            let mut rgba = vec![0u8; 8 * 8 * 4];
            for pixel in rgba.chunks_exact_mut(4) {
                pixel.copy_from_slice(&[0, 0, 0, 0]);
            }
            for y in 3..5 {
                for x in 3..5 {
                    rgba[(y * 8 + x) * 4..(y * 8 + x) * 4 + 4]
                        .copy_from_slice(&[255, 255, 255, 255]);
                }
            }
            for y in 0..2 {
                for x in 0..2 {
                    rgba[(y * 8 + x) * 4..(y * 8 + x) * 4 + 4]
                        .copy_from_slice(&[255, 255, 255, 255]);
                }
            }
            writer.write_image_data(&rgba).unwrap();
        }
        let mask = decode_png_mask(&"a".repeat(64), &bytes).unwrap();
        assert_eq!(mask.report.source, "png_alpha_mask");
        assert!(mask.report.foreground_fraction > 0.1);
        assert_eq!(mask.report.connected_foreground_components, 2);
        assert_eq!(mask.report.discarded_foreground_fraction, 0.0);
    }

    #[test]
    fn border_threshold_segments_rgb_and_blocks_large_discarded_components() {
        let encode = |with_disconnected_component: bool| {
            let mut bytes = Vec::new();
            {
                let mut encoder = Encoder::new(&mut bytes, 32, 32);
                encoder.set_color(ColorType::Rgb);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().unwrap();
                let mut rgb = vec![32u8; 32 * 32 * 3];
                for y in 10..22 {
                    for x in 10..22 {
                        rgb[(y * 32 + x) * 3..(y * 32 + x) * 3 + 3].copy_from_slice(&[220, 90, 40]);
                    }
                }
                if with_disconnected_component {
                    for y in 2..6 {
                        for x in 2..6 {
                            rgb[(y * 32 + x) * 3..(y * 32 + x) * 3 + 3]
                                .copy_from_slice(&[220, 90, 40]);
                        }
                    }
                }
                writer.write_image_data(&rgb).unwrap();
            }
            bytes
        };
        let mask = decode_png_mask(&"b".repeat(64), &encode(false)).unwrap();
        assert_eq!(mask.report.source, "border_color_threshold");
        assert!(mask.report.foreground_fraction > 0.1 && mask.report.foreground_fraction < 0.3);
        assert!(!mask.report.touches_image_edge);
        let error = decode_png_mask(&"c".repeat(64), &encode(true))
            .err()
            .unwrap();
        assert!(error.contains("descartaria"));
    }

    #[cfg(feature = "tauri-test-host")]
    #[tokio::test]
    async fn reconstructs_from_four_axel_views_and_reserves_right_view_for_independent_evaluation()
    {
        use tauri::Manager;
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let app_data_root = std::env::temp_dir().join(format!("normandy-visual-hull-{nonce}"));
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(app_data_root.clone()),
        );
        let app = tauri::test::mock_builder().build(context).unwrap();
        let local = app.handle().path().app_local_data_dir().unwrap();
        std::fs::create_dir_all(super::super::personal_workspace_directory(&local)).unwrap();
        let sources: [(&str, &str, &[u8]); 5] = [
            ("front.png", "front", include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/front-reference.png")),
            ("left.png", "left_side", include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/left-reference.png")),
            ("rear.png", "rear", include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/rear-reference.png")),
            ("top.png", "top", include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/top-reference.png")),
            ("right.png", "right_side", include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/right-reference.png")),
        ];
        let mut imported = Vec::new();
        for (filename, _, bytes) in &sources {
            imported.push(
                super::super::project_assets::import_personal_image_for_test(
                    app.handle(),
                    (*filename).into(),
                    "image/png".into(),
                    bytes.to_vec(),
                )
                .unwrap(),
            );
        }
        let request = GenerateRequest {
            operation_id: "12345678-1234-abcd-1234-1234567890ab".into(),
            item_id: "axel-visual-hull-test".into(),
            references: [0usize, 1, 2, 3]
                .iter()
                .map(|index| ViewInput {
                    asset_id: imported[*index].asset_id.clone(),
                    perspective: sources[*index].1.into(),
                    camera: None,
                })
                .collect(),
            evaluation_asset_id: imported[4].asset_id.clone(),
            evaluation_perspective: "right_side".into(),
            evaluation_camera: None,
            resolution: 32,
        };
        let result = perform_reconstruction(request, app.handle().clone()).unwrap();
        assert_eq!(result.report.training_asset_ids.len(), 4);
        assert_eq!(result.report.mask_reports.len(), 5);
        assert!(!result
            .report
            .training_asset_ids
            .contains(&result.report.held_out_asset_id));
        assert_eq!(result.report.held_out_asset_id, imported[4].asset_id);
        assert_eq!(result.report.estimated_cameras, 5);
        let report_value = serde_json::to_value(&result.report).unwrap();
        assert!(report_value["baselinePhase2A"]["warning"].is_string());
        assert!(report_value["baselinePhase2a"].is_null());
        assert_eq!(
            result.report.dimension_views_used, 3,
            "the reserved image must not affect estimated object dimensions"
        );
        assert_eq!(
            result.report.dimension_calibration_source,
            "estimated_from_training_silhouette_aspect_ratios"
        );
        assert!(
            result.report.held_out_silhouette_iou > 0.45,
            "held-out right-view IoU was {}",
            result.report.held_out_silhouette_iou
        );
        assert_eq!(result.report.resolution_xyz[0], 32);
        assert!(result.report.vertices > 3 && result.report.triangles > 1);
        assert_eq!(result.report.boundary_edges, 0);
        assert_eq!(result.report.non_manifold_edges, 0);
        assert_eq!(result.asset.mime, "model/gltf-binary");
        assert_eq!(
            result.asset.filename,
            "visual-hull-12345678-1234-abcd-1234-1234567890ab.glb"
        );
        assert!(result.asset.file_available);
        let evidence_directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../references/normandy-4e4k2-visual-hull-poc/phase2b-holdout-right");
        if std::env::var_os("NORMANDY_VISUAL_HULL_EVIDENCE_DIR")
            .is_some_and(|value| std::path::PathBuf::from(value) == evidence_directory)
        {
            std::fs::create_dir_all(&evidence_directory).unwrap();
            std::fs::write(
                evidence_directory.join("axel-visual-hull-holdout-right.glb"),
                &result.generated_model_bytes,
            )
            .unwrap();
            std::fs::write(
                evidence_directory.join("reconstruction-report.json"),
                serde_json::to_vec_pretty(&result.report).unwrap(),
            )
            .unwrap();
            for comparison in &result.silhouette_comparisons {
                let label = if comparison.independent_holdout {
                    "holdout-right"
                } else {
                    "train"
                };
                let id = &comparison.asset_id[..12];
                for (suffix, data_url) in [
                    ("reference", &comparison.reference_png_data_url),
                    ("projected", &comparison.reconstruction_png_data_url),
                ] {
                    let encoded = data_url.strip_prefix("data:image/png;base64,").unwrap();
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(encoded)
                        .unwrap();
                    std::fs::write(
                        evidence_directory.join(format!("{label}-{id}-{suffix}.png")),
                        bytes,
                    )
                    .unwrap();
                }
            }
        }
        drop(app);
        std::fs::remove_dir_all(app_data_root).unwrap();
    }
}
