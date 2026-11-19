use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::AppHandle;

const MAX_REFERENCES: usize = 100;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MultiviewInputRequest {
    schema_version: String,
    operation_id: String,
    project_id: String,
    #[serde(rename = "studio3DItemId")]
    studio3d_item_id: String,
    project_association: Option<String>,
    primary_reference_asset_id: String,
    generation_input_asset_id: String,
    references: Vec<ReferenceInput>,
    backend: String,
    mode: String,
    output_preferences: OutputPreferences,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReferenceInput {
    asset_id: String,
    perspective: String,
    purpose: String,
    priority: u8,
    selected_for_processing: bool,
    camera: Option<CameraMetadata>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CameraMetadata {
    projection: Option<String>,
    focal_length_mm: Option<f64>,
    sensor_width_mm: Option<f64>,
    orthographic_scale: Option<f64>,
    principal_point: Option<[f64; 2]>,
    camera_position: Option<[f64; 3]>,
    camera_orientation_quaternion: Option<[f64; 4]>,
    calibration_confidence: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OutputPreferences {
    format: String,
    include_textures: bool,
    include_pbr: bool,
    preserve_geometry: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackendCapabilities {
    backend: String,
    mode: String,
    input_mode: &'static str,
    supports_multiple_images: bool,
    maximum_input_images: usize,
    supports_camera_metadata: bool,
    preserves_existing_geometry: bool,
    separates_components: bool,
    supports_pbr_texture_output: bool,
    gpu_backend: &'static str,
    gpu_target: &'static str,
    evidence: &'static str,
    note: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MultiviewPreflightResult {
    operation_id: String,
    received_reference_asset_ids: Vec<String>,
    accepted_reference_asset_ids: Vec<String>,
    engine_input_reference_asset_ids: Vec<String>,
    capabilities: BackendCapabilities,
}

fn is_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_operation_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn valid_perspective(value: &str) -> bool {
    matches!(
        value,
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
            | "component_detail"
            | "side"
            | "three_quarter"
            | "other"
    )
}

fn valid_purpose(value: &str) -> bool {
    matches!(
        value,
        "geometry" | "appearance" | "geometry_and_appearance" | "detail"
    )
}

fn valid_camera(camera: &CameraMetadata) -> bool {
    let bounded = |value: Option<f64>, minimum: f64, maximum: f64| {
        value.map_or(true, |number| {
            number.is_finite() && number >= minimum && number <= maximum
        })
    };
    let finite_array = |values: Option<&[f64]>| {
        values.map_or(true, |values| {
            values
                .iter()
                .all(|value| value.is_finite() && value.abs() <= 1_000_000.0)
        })
    };
    bounded(camera.focal_length_mm, 1.0, 2_000.0)
        && bounded(camera.sensor_width_mm, 1.0, 200.0)
        && camera.projection.as_ref().map_or(true, |projection| matches!(projection.as_str(), "orthographic" | "perspective"))
        && bounded(camera.orthographic_scale, 0.01, 10_000.0)
        && camera.principal_point.as_ref().map_or(true, |point| point.iter().all(|value| value.is_finite() && (0.0..=1.0).contains(value)))
        && bounded(camera.calibration_confidence, 0.0, 1.0)
        && finite_array(
            camera
                .camera_position
                .as_ref()
                .map(|values| values.as_slice()),
        )
        && finite_array(
            camera
                .camera_orientation_quaternion
                .as_ref()
                .map(|values| values.as_slice()),
        )
}

fn backend_capabilities(backend: &str, mode: &str) -> Result<BackendCapabilities, String> {
    match backend {
        "modelado_triposr" if mode == "new_model" => Ok(BackendCapabilities {
            backend: backend.into(),
            mode: mode.into(),
            input_mode: "single_image",
            supports_multiple_images: false,
            maximum_input_images: 1,
            supports_camera_metadata: false,
            preserves_existing_geometry: false,
            separates_components: false,
            supports_pbr_texture_output: false,
            gpu_backend: "DirectML",
            gpu_target: "Detected by Modelado at execution; not probed by this preflight",
            evidence: "code_contract",
            note: "Modelado/TripoSR CLI receives one image path. Extra references are forwarded only to this preflight and are not consumed by inference.",
        }),
        "trellis_cpp" if matches!(mode, "new_model" | "geometry_only" | "full") => Ok(BackendCapabilities {
            backend: backend.into(),
            mode: mode.into(),
            input_mode: "single_image",
            supports_multiple_images: false,
            maximum_input_images: 1,
            supports_camera_metadata: false,
            preserves_existing_geometry: false,
            separates_components: false,
            supports_pbr_texture_output: mode == "full",
            gpu_backend: "Vulkan",
            gpu_target: "AMD Radeon RX 6750 XT (runtime profile configuration)",
            evidence: "code_contract",
            note: "trellis.cpp receives one image path; full mode textures its generated geometry and is not a texture-only operation on an approved mesh. Runtime availability is checked separately; inference has not been verified by this preflight.",
        }),
        _ => Err("Backend ou modo de processamento 3D desconhecido/incompatível.".into()),
    }
}

#[tauri::command]
pub(super) async fn studio3d_multiview_preflight(
    request: MultiviewInputRequest,
    app: AppHandle,
) -> Result<MultiviewPreflightResult, String> {
    studio3d_multiview_preflight_for_runtime(request, app).await
}

async fn studio3d_multiview_preflight_for_runtime<R: tauri::Runtime>(
    request: MultiviewInputRequest,
    app: AppHandle<R>,
) -> Result<MultiviewPreflightResult, String> {
    if request.schema_version != "normandy.studio3d.multiview-input.v1"
        || !is_operation_id(&request.operation_id)
        || request.project_id.is_empty()
        || request.project_id.len() > 32_768
        || request.project_id.chars().any(char::is_control)
        || !safe_item_id(&request.studio3d_item_id)
        || request
            .project_association
            .as_ref()
            .is_some_and(|path| path.len() > 32_768 || path.chars().any(char::is_control))
        || request.references.is_empty()
        || request.references.len() > MAX_REFERENCES
        || !is_sha256(&request.primary_reference_asset_id)
        || !is_sha256(&request.generation_input_asset_id)
        || request.output_preferences.format != "glb"
    {
        return Err(
            "O contrato de entrada multivista é inválido ou excede os limites permitidos.".into(),
        );
    }
    let capabilities = backend_capabilities(&request.backend, &request.mode)?;
    if request.output_preferences.preserve_geometry != capabilities.preserves_existing_geometry {
        return Err(
            "A preferência de preservação geométrica diverge da capacidade declarada pelo backend."
                .into(),
        );
    }
    if request.output_preferences.include_textures != (request.mode != "geometry_only") {
        return Err("A preferência de textura diverge do modo de processamento solicitado.".into());
    }
    if request.output_preferences.include_pbr && !capabilities.supports_pbr_texture_output {
        return Err("O backend selecionado não declara saída PBR neste modo.".into());
    }

    let assets = super::project_assets::personal_assets_list_for_runtime(app.clone()).await?;
    let mut seen = HashSet::new();
    let mut reference_project_id: Option<String> = None;
    let mut primary_count = 0usize;
    for reference in &request.references {
        if !is_sha256(&reference.asset_id)
            || !seen.insert(reference.asset_id.to_ascii_lowercase())
            || !valid_perspective(&reference.perspective)
            || !valid_purpose(&reference.purpose)
            || reference.priority > 100
            || !reference.selected_for_processing
            || reference
                .camera
                .as_ref()
                .is_some_and(|camera| !valid_camera(camera))
        {
            return Err("Uma referência multivista é inválida, repetida ou não está selecionada para esta operação.".into());
        }
        if reference
            .asset_id
            .eq_ignore_ascii_case(&request.primary_reference_asset_id)
        {
            primary_count += 1;
        }
        let asset = assets
            .iter()
            .find(|asset| asset.asset_id.eq_ignore_ascii_case(&reference.asset_id))
            .ok_or_else(|| {
                format!(
                    "A referência {} não existe no armazenamento pessoal.",
                    reference.asset_id
                )
            })?;
        if asset.profile_id != "personal"
            || !asset.file_available
            || asset.size == 0
            || asset.size > 5 * 1024 * 1024
            || !matches!(
                asset.mime.as_str(),
                "image/png" | "image/jpeg" | "image/webp"
            )
            || !asset.sha256.eq_ignore_ascii_case(&asset.asset_id)
        {
            return Err(format!("A referência {} está indisponível, não é imagem ou falhou na verificação de Asset.", reference.asset_id));
        }
        if reference_project_id
            .as_ref()
            .is_some_and(|project_id| project_id != &asset.project_id)
        {
            return Err(
                "As imagens selecionadas pertencem a escopos diferentes de Assets pessoais.".into(),
            );
        }
        reference_project_id = Some(asset.project_id.clone());
    }
    if primary_count != 1 {
        return Err("A imagem principal deve constar exatamente uma vez no conjunto multivista selecionado.".into());
    }

    if !request
        .generation_input_asset_id
        .eq_ignore_ascii_case(&request.primary_reference_asset_id)
    {
        let prepared = assets
            .iter()
            .find(|asset| {
                asset
                    .asset_id
                    .eq_ignore_ascii_case(&request.generation_input_asset_id)
            })
            .ok_or("A entrada preparada da geração não existe no armazenamento pessoal.")?;
        if prepared.profile_id != "personal"
            || !prepared.file_available
            || prepared.size == 0
            || prepared.size > 5 * 1024 * 1024
            || !matches!(
                prepared.mime.as_str(),
                "image/png" | "image/jpeg" | "image/webp"
            )
            || !prepared.sha256.eq_ignore_ascii_case(&prepared.asset_id)
            || reference_project_id
                .as_ref()
                .is_some_and(|project_id| project_id != &prepared.project_id)
        {
            return Err("A imagem preparada não pertence ao mesmo escopo ou não é válida para processamento.".into());
        }
    }

    let received_reference_asset_ids = request
        .references
        .iter()
        .map(|reference| reference.asset_id.clone())
        .collect::<Vec<_>>();
    let engine_input_reference_asset_ids = vec![request.generation_input_asset_id.clone()];
    Ok(MultiviewPreflightResult {
        operation_id: request.operation_id,
        accepted_reference_asset_ids: received_reference_asset_ids.clone(),
        received_reference_asset_ids,
        engine_input_reference_asset_ids,
        capabilities,
    })
}

fn safe_item_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::{
        backend_capabilities, is_operation_id, is_sha256, safe_item_id, valid_perspective,
        valid_purpose,
    };

    #[test]
    fn declares_current_engines_as_single_image_even_when_multiview_contract_accepts_a_list() {
        for (backend, mode) in [
            ("modelado_triposr", "new_model"),
            ("trellis_cpp", "full"),
            ("trellis_cpp", "geometry_only"),
        ] {
            let capabilities = backend_capabilities(backend, mode).expect("known backend and mode");
            assert_eq!(capabilities.input_mode, "single_image");
            assert!(!capabilities.supports_multiple_images);
            assert_eq!(capabilities.maximum_input_images, 1);
            assert!(!capabilities.separates_components);
        }
    }

    #[test]
    fn validates_identifiers_perspectives_and_reference_purposes() {
        assert!(is_operation_id("12345678-1234-abcd-1234-1234567890ab"));
        assert!(!is_operation_id("../12345678-1234-abcd-1234-1234567890ab"));
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256(&"g".repeat(64)));
        assert!(safe_item_id("riffshot_vehicle-01"));
        assert!(!safe_item_id("../outside"));
        assert!(valid_perspective("rear_right_diagonal"));
        assert!(!valid_perspective("unknown"));
        assert!(valid_purpose("geometry_and_appearance"));
        assert!(!valid_purpose("everything"));
    }

    #[test]
    fn deserializes_the_typescript_studio3d_item_id_casing() {
        let request: super::MultiviewInputRequest = serde_json::from_value(serde_json::json!({
            "schemaVersion": "normandy.studio3d.multiview-input.v1",
            "operationId": "12345678-1234-abcd-1234-1234567890ab",
            "projectId": "riffshot-project",
            "studio3DItemId": "riffshot-vehicle-test",
            "projectAssociation": null,
            "primaryReferenceAssetId": "a".repeat(64),
            "generationInputAssetId": "a".repeat(64),
            "references": [{
                "assetId": "a".repeat(64), "perspective": "front", "purpose": "geometry",
                "priority": 100, "selectedForProcessing": true
            }],
            "backend": "modelado_triposr", "mode": "new_model",
            "outputPreferences": {
                "format": "glb", "includeTextures": true, "includePbr": false, "preserveGeometry": false
            }
        })).expect("deserialize the TypeScript request contract");
        assert_eq!(request.studio3d_item_id, "riffshot-vehicle-test");
    }

    #[cfg(feature = "tauri-test-host")]
    #[tokio::test]
    async fn native_preflight_accepts_real_axel_front_side_rear_and_excludes_unselected_top() {
        use tauri::Manager;

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock is after epoch")
            .as_nanos();
        let app_data_root = std::env::temp_dir().join(format!(
            "normandy-riffshot-stage1-assets-{}-{nonce}",
            std::process::id()
        ));
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(app_data_root.clone()),
        );
        let app = tauri::test::mock_builder()
            .build(context)
            .expect("build isolated Tauri test host");
        let app_local_data = app
            .handle()
            .path()
            .app_local_data_dir()
            .expect("resolve isolated Tauri local data");
        std::fs::create_dir_all(super::super::personal_workspace_directory(&app_local_data))
            .expect("create isolated personal workspace for Assets");

        let images: [(&str, &str, &[u8]); 4] = [
            (
                "front-reference.png",
                "front",
                include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/front-reference.png"),
            ),
            (
                "left-reference.png",
                "left_side",
                include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/left-reference.png"),
            ),
            (
                "rear-reference.png",
                "rear",
                include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/rear-reference.png"),
            ),
            (
                "top-reference.png",
                "top",
                include_bytes!("../../references/normandy-4e4k1-multiview-prep/staging/run-23-front-rear-top-confirmed-components/input/top-reference.png"),
            ),
        ];
        let mut imported = Vec::new();
        for (filename, _perspective, bytes) in &images {
            imported.push(
                super::super::project_assets::import_personal_image_for_test(
                    app.handle(),
                    (*filename).into(),
                    "image/png".into(),
                    bytes.to_vec(),
                )
                .expect("import real PNG into isolated personal Assets"),
            );
        }
        assert_eq!(imported.len(), 4);
        assert!(imported.iter().all(|asset| asset.profile_id == "personal"
            && asset.file_available
            && asset.mime == "image/png"
            && asset.sha256 == asset.asset_id));

        let selected = [&imported[0], &imported[1], &imported[2]];
        let request = super::MultiviewInputRequest {
            schema_version: "normandy.studio3d.multiview-input.v1".into(),
            operation_id: "12345678-1234-abcd-1234-1234567890ab".into(),
            project_id: "riffshot-racing-stage1-test".into(),
            studio3d_item_id: "riffshot-vehicle-test".into(),
            project_association: Some("C:/RiffshotRacing".into()),
            primary_reference_asset_id: selected[0].asset_id.clone(),
            generation_input_asset_id: selected[0].asset_id.clone(),
            references: selected
                .iter()
                .enumerate()
                .map(|(index, asset)| super::ReferenceInput {
                    asset_id: asset.asset_id.clone(),
                    perspective: images[index].1.into(),
                    purpose: if index == 2 {
                        "appearance"
                    } else {
                        "geometry_and_appearance"
                    }
                    .into(),
                    priority: 100 - (index as u8 * 10),
                    selected_for_processing: true,
                    camera: None,
                })
                .collect(),
            backend: "modelado_triposr".into(),
            mode: "new_model".into(),
            output_preferences: super::OutputPreferences {
                format: "glb".into(),
                include_textures: true,
                include_pbr: false,
                preserve_geometry: false,
            },
        };

        let result = super::studio3d_multiview_preflight_for_runtime(request, app.handle().clone())
            .await
            .expect("native Tauri command accepts the three selected real images");
        let selected_ids = selected
            .iter()
            .map(|asset| asset.asset_id.clone())
            .collect::<Vec<_>>();
        assert_eq!(result.received_reference_asset_ids, selected_ids);
        assert_eq!(result.accepted_reference_asset_ids, selected_ids);
        assert_eq!(
            result.engine_input_reference_asset_ids,
            vec![imported[0].asset_id.clone()]
        );
        assert!(!result.capabilities.supports_multiple_images);
        assert_eq!(result.capabilities.maximum_input_images, 1);
        assert!(!result
            .received_reference_asset_ids
            .contains(&imported[3].asset_id));

        drop(app);
        std::fs::remove_dir_all(app_data_root).expect("remove only isolated temporary Assets");
    }
}
