use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    // all in 0..1, relative to the image
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub operation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub technique_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<Region>,
    pub suggested: bool,
}

/// A reference with no tags is in the Inbox (derived, never stored).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creator: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub file: String,
    pub hash: String,
    pub width: u32,
    pub height: u32,
    /// ISO-8601
    pub added_at: String,
    pub tags: Vec<Tag>,
    /// The path inside the imported folder, its name first, with `/` on every system.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// An animated GIF, WebP or PNG.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub animated: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: String,
    pub from_ref: String,
    pub to_ref: String,
    pub why: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub id: String,
    pub name: String,
    pub reference_ids: Vec<String>,
}

/// Where a trashed reference stood on a board, counted as in `Trashed.index`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub board_id: String,
    pub index: usize,
}

/// A reference in the Trash, with what a restore puts back (`edit::trash`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub reference: Reference,
    /// Its place in `LibraryData.references` with the pictures in the Trash counted too, each at
    /// its own place. So they can come back in any order.
    pub index: usize,
    pub links: Vec<Link>,
    pub boards: Vec<Place>,
    /// ISO-8601
    pub removed_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryData {
    pub version: u32,
    pub references: Vec<Reference>,
    pub links: Vec<Link>,
    pub boards: Vec<Board>,
    /// Oldest first (version 2).
    #[serde(default)]
    pub trash: Vec<Trashed>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_is_camel_case_and_skips_none() {
        let t = Tag {
            id: "t1".into(),
            operation_id: "op".into(),
            technique_id: Some("tech".into()),
            branch_id: Some("br".into()),
            region: None,
            suggested: false,
        };
        let v = serde_json::to_value(&t).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"id": "t1", "operationId": "op", "techniqueId": "tech", "branchId": "br", "suggested": false})
        );
        assert_eq!(serde_json::from_value::<Tag>(v).unwrap(), t);
    }
}
