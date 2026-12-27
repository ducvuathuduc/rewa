#[derive(Clone)]
pub struct Profile {
    pub name: String,
    pub email: Option<String>,
    pub age: Option<f64>,
}

/// None: the field is not in the patch. Some(None): it is null.
pub struct Patch {
    pub name: Option<String>,
    pub email: Option<Option<String>>,
    pub age: Option<Option<f64>>,
}

/// The profile after an edit. A field that is not in the patch stays, and null clears it.
pub fn apply_patch(profile: &Profile, patch: &Patch) -> Profile {
    Profile {
        name: patch
            .name
            .clone()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| profile.name.clone()),
        email: match &patch.email {
            Some(Some(email)) if email.is_empty() => profile.email.clone(),
            Some(email) => email.clone(),
            None => profile.email.clone(),
        },
        age: match patch.age {
            Some(Some(age)) if age == 0.0 => profile.age,
            Some(age) => age,
            None => profile.age,
        },
    }
}
