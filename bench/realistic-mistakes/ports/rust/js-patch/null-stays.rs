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
        name: patch.name.clone().unwrap_or_else(|| profile.name.clone()),
        email: patch
            .email
            .clone()
            .flatten()
            .or_else(|| profile.email.clone()),
        age: patch.age.flatten().or(profile.age),
    }
}
