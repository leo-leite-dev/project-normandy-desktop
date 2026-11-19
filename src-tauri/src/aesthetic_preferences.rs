const SECTION_HEADING: &str = "Preferências estéticas que quero registrar:";
const EVOLUTION_SECTION_HEADING: &str = "Evoluções de preferências estéticas que quero registrar:";
const MAX_PREFERENCES_PER_REFLECTION: usize = 8;
const MAX_EVOLUTIONS_PER_REFLECTION: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ParsedPreference {
    pub characteristic: String,
    pub preference: String,
    pub justification: String,
    pub maturity: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ParsedEvolution {
    pub previous_characteristic: String,
    pub previous_preference: String,
    pub action: &'static str,
    pub new_evaluation: String,
    pub new_characteristic: Option<String>,
    pub new_preference: Option<String>,
    pub reason: String,
    pub evidence: String,
    pub maturity: &'static str,
}

pub(super) fn extract_from_personal_reflection(text: &str) -> Vec<ParsedPreference> {
    if text.len() > 4 * 1024 {
        return Vec::new();
    }
    let Some(section_start) = text
        .lines()
        .position(|line| normalized_heading(line) == SECTION_HEADING)
    else {
        return Vec::new();
    };

    let mut parsed = Vec::new();
    let mut malformed = false;
    for line in text.lines().skip(section_start + 1) {
        let line = line.trim();
        if line.is_empty() {
            if !parsed.is_empty() {
                break;
            }
            continue;
        }
        if !line.starts_with("- ") {
            if parsed.is_empty() {
                continue;
            }
            break;
        }
        match parse_preference_line(&line[2..]) {
            Some(preference) => parsed.push(preference),
            None => {
                malformed = true;
                break;
            }
        }
        if parsed.len() > MAX_PREFERENCES_PER_REFLECTION {
            malformed = true;
            break;
        }
    }

    if malformed {
        Vec::new()
    } else {
        parsed
    }
}

pub(super) fn extract_evolutions_from_personal_reflection(text: &str) -> Vec<ParsedEvolution> {
    if text.len() > 4 * 1024 {
        return Vec::new();
    }
    let Some(section_start) = text
        .lines()
        .position(|line| normalized_heading(line) == EVOLUTION_SECTION_HEADING)
    else {
        return Vec::new();
    };

    let mut parsed = Vec::new();
    for line in text.lines().skip(section_start + 1) {
        let line = line.trim();
        if line.is_empty() {
            if !parsed.is_empty() {
                break;
            }
            continue;
        }
        if !line.starts_with("- ") {
            if parsed.is_empty() {
                continue;
            }
            break;
        }
        let Some(evolution) = parse_evolution_line(&line[2..]) else {
            return Vec::new();
        };
        parsed.push(evolution);
        if parsed.len() > MAX_EVOLUTIONS_PER_REFLECTION {
            return Vec::new();
        }
    }
    parsed
}

fn normalized_heading(line: &str) -> &str {
    line.trim().trim_matches('*').trim_matches('_').trim()
}

fn parse_preference_line(line: &str) -> Option<ParsedPreference> {
    let mut fields = line.split(" | ");
    let characteristic = field_value(fields.next()?, "característica:")?;
    let preference = field_value(fields.next()?, "preferência:")?;
    let justification = field_value(fields.next()?, "justificativa:")?;
    let maturity = field_value(fields.next()?, "caráter:")?;
    if fields.next().is_some()
        || !valid_text(characteristic, 120)
        || !valid_text(preference, 180)
        || !valid_text(justification, 280)
    {
        return None;
    }
    let maturity = match maturity.to_lowercase().as_str() {
        "provisória" | "provisoria" => "provisional",
        "consolidada" => "consolidated",
        _ => return None,
    };
    Some(ParsedPreference {
        characteristic: characteristic.to_string(),
        preference: preference.to_string(),
        justification: justification.to_string(),
        maturity,
    })
}

fn parse_evolution_line(line: &str) -> Option<ParsedEvolution> {
    let mut fields = line.split(" | ");
    let previous = field_value(fields.next()?, "preferência anterior:")?;
    let (previous_characteristic, previous_preference) = previous.split_once(" :: ")?;
    let previous_characteristic = previous_characteristic.trim();
    let previous_preference = previous_preference.trim();
    let action = match field_value(fields.next()?, "evolução:")?
        .to_lowercase()
        .as_str()
    {
        "fortalecer" => "strengthen",
        "revisar" => "revise",
        "substituir" => "replace",
        "abandonar" => "abandon",
        _ => return None,
    };
    let new_evaluation = field_value(fields.next()?, "nova avaliação:")?;
    let new_characteristic = field_value(fields.next()?, "nova característica:")?;
    let new_preference = field_value(fields.next()?, "nova preferência:")?;
    let reason = field_value(fields.next()?, "motivo:")?;
    let evidence = field_value(fields.next()?, "evidência:")?;
    let maturity = match field_value(fields.next()?, "caráter:")?
        .to_lowercase()
        .as_str()
    {
        "provisória" | "provisoria" => "provisional",
        "consolidada" => "consolidated",
        _ => return None,
    };
    if fields.next().is_some()
        || !valid_text(previous_characteristic, 120)
        || !valid_text(previous_preference, 180)
        || !valid_text(new_evaluation, 220)
        || !valid_text(reason, 280)
        || !valid_text(evidence, 280)
    {
        return None;
    }
    if action == "abandon" {
        if !new_characteristic.eq_ignore_ascii_case("nenhuma")
            || !new_preference.eq_ignore_ascii_case("nenhuma")
        {
            return None;
        }
        Some(ParsedEvolution {
            previous_characteristic: previous_characteristic.into(),
            previous_preference: previous_preference.into(),
            action,
            new_evaluation: new_evaluation.into(),
            new_characteristic: None,
            new_preference: None,
            reason: reason.into(),
            evidence: evidence.into(),
            maturity,
        })
    } else if valid_text(new_characteristic, 120) && valid_text(new_preference, 180) {
        Some(ParsedEvolution {
            previous_characteristic: previous_characteristic.into(),
            previous_preference: previous_preference.into(),
            action,
            new_evaluation: new_evaluation.into(),
            new_characteristic: Some(new_characteristic.into()),
            new_preference: Some(new_preference.into()),
            reason: reason.into(),
            evidence: evidence.into(),
            maturity,
        })
    } else {
        None
    }
}

fn field_value<'a>(field: &'a str, expected_label: &str) -> Option<&'a str> {
    let (label, value) = field.split_once(':')?;
    if !label
        .trim()
        .eq_ignore_ascii_case(expected_label.trim_end_matches(':'))
    {
        return None;
    }
    Some(value.trim())
}

fn valid_text(value: &str, maximum_chars: usize) -> bool {
    !value.is_empty()
        && value.chars().count() <= maximum_chars
        && !value.chars().any(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::{extract_evolutions_from_personal_reflection, extract_from_personal_reflection};

    #[test]
    fn extracts_only_explicit_grounded_preferences_with_maturity() {
        let reflection = "Minha opinião: aprecio o visual atual, embora a avaliação tenha notado iluminação irregular.\n\nPreferências estéticas que quero registrar:\n- Característica: iluminação | Preferência: luz suave e uniforme | Justificativa: combina com a atmosfera serena descrita na minha personalidade e corrige a irregularidade observada. | Caráter: provisória\n- Característica: paleta | Preferência: manter azul e ciano | Justificativa: essa combinação aparece nas avaliações anteriores e continua sendo uma escolha estética que prefiro. | Caráter: consolidada";
        let preferences = extract_from_personal_reflection(reflection);
        assert_eq!(preferences.len(), 2);
        assert_eq!(preferences[0].characteristic, "iluminação");
        assert_eq!(preferences[0].preference, "luz suave e uniforme");
        assert_eq!(preferences[0].maturity, "provisional");
        assert_eq!(preferences[1].maturity, "consolidated");
    }

    #[test]
    fn recognizes_the_markdown_bold_heading_used_by_saved_reflections() {
        let reflection = "A estética futurista me atrai por causa da ficção científica.\n\n**Preferências estéticas que quero registrar:**\n- Característica: atmosfera | Preferência: futurista, com elementos digitais e luzes azuis | Justificativa: os elementos descritos pelo Qwen combinam com minha afinidade registrada por ficção científica. | Caráter: provisória";
        let preferences = extract_from_personal_reflection(reflection);
        assert_eq!(preferences.len(), 1);
        assert_eq!(
            preferences[0].preference,
            "futurista, com elementos digitais e luzes azuis"
        );
        assert_eq!(preferences[0].maturity, "provisional");
    }

    #[test]
    fn ignores_casual_opinions_without_the_explicit_memory_section() {
        assert!(extract_from_personal_reflection(
            "Gosto da luz atual e talvez prefira tons suaves."
        )
        .is_empty());
        assert!(extract_from_personal_reflection(
            "Preferências estéticas que quero registrar:\nNenhuma preferência específica."
        )
        .is_empty());
    }

    #[test]
    fn rejects_the_entire_malformed_or_unbounded_preference_section() {
        let partial = "Preferências estéticas que quero registrar:\n- Característica: paleta | Preferência: azul | Justificativa: aparece no histórico | Caráter: provisória\n- Talvez eu goste de tons verdes.";
        assert!(extract_from_personal_reflection(partial).is_empty());
        let ungrounded = "Preferências estéticas que quero registrar:\n- Característica: paleta | Preferência: azul | Justificativa: porque sim | Caráter: permanente";
        assert!(extract_from_personal_reflection(ungrounded).is_empty());
    }

    #[test]
    fn parses_only_explicit_evolution_actions_with_previous_state_reason_and_evidence() {
        let reflection = "Evoluções de preferências estéticas que quero registrar:\n- Preferência anterior: paleta :: azul e ciano | Evolução: revisar | Nova avaliação: continuo a gostar do azul, mas agora prefiro menos ciano | Nova característica: paleta | Nova preferência: azul com ciano discreto | Motivo: a luz ciano antes me parecia marcante, mas a reflexão atual valoriza uma composição mais serena | Evidência: o Qwen registrou iluminação ciano intensa e eu a considerei excessiva nesta reflexão | Caráter: provisória\n- Preferência anterior: fundo :: cenário futurista | Evolução: abandonar | Nova avaliação: já não quero manter uma preferência sobre o cenário | Nova característica: nenhuma | Nova preferência: nenhuma | Motivo: não tenho base para afirmar uma preferência estável | Evidência: a última avaliação foi inconclusiva sobre o fundo | Caráter: provisória";
        let evolutions = extract_evolutions_from_personal_reflection(reflection);
        assert_eq!(evolutions.len(), 2);
        assert_eq!(evolutions[0].action, "revise");
        assert_eq!(evolutions[0].previous_preference, "azul e ciano");
        assert_eq!(
            evolutions[0].new_preference.as_deref(),
            Some("azul com ciano discreto")
        );
        assert_eq!(
            evolutions[0].evidence,
            "o Qwen registrou iluminação ciano intensa e eu a considerei excessiva nesta reflexão"
        );
        assert_eq!(evolutions[1].action, "abandon");
        assert!(evolutions[1].new_preference.is_none());
    }

    #[test]
    fn recognizes_strengthening_and_replacement_without_forcing_other_reflections_to_change() {
        let reflection = "Evoluções de preferências estéticas que quero registrar:\n- Preferência anterior: maquiagem :: delineado azul discreto | Evolução: fortalecer | Nova avaliação: continuo escolhendo esse detalhe como parte do meu estilo | Nova característica: maquiagem | Nova preferência: delineado azul discreto | Motivo: a nova observação continua compatível com a preferência que já formulei | Evidência: o Qwen voltou a observar o delineado azul na imagem atual | Caráter: consolidada\n- Preferência anterior: iluminação :: luz azul intensa | Evolução: substituir | Nova avaliação: agora prefiro luz azul suave em vez de luz intensa | Nova característica: iluminação | Nova preferência: luz azul suave | Motivo: a intensidade anterior distrai da composição | Evidência: a reflexão atual considera a iluminação desigual descrita pelo Qwen | Caráter: provisória";
        let evolutions = extract_evolutions_from_personal_reflection(reflection);
        assert_eq!(
            evolutions
                .iter()
                .map(|item| item.action)
                .collect::<Vec<_>>(),
            ["strengthen", "replace"]
        );
        assert_eq!(evolutions[0].maturity, "consolidated");
        assert_eq!(
            evolutions[1].new_preference.as_deref(),
            Some("luz azul suave")
        );
    }

    #[test]
    fn casual_restatements_do_not_create_evolution_records() {
        assert!(extract_evolutions_from_personal_reflection(
            "Hoje talvez eu goste mais de luz azul."
        )
        .is_empty());
    }
}
