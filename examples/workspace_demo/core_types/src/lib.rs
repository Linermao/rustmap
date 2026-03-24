pub trait Entity {
    fn id(&self) -> u64;
}

pub trait Named: Entity {
    fn name(&self) -> &str;
}

#[derive(Debug, Clone)]
pub enum Role {
    Admin,
    User,
}

#[derive(Debug, Clone)]
pub struct User {
    pub id: u64,
    pub name: String,
    pub role: Role,
}

impl Entity for User {
    fn id(&self) -> u64 {
        self.id
    }
}

impl Named for User {
    fn name(&self) -> &str {
        &self.name
    }
}

pub fn display_name(entity: &impl Named) -> String {
    format!("{}#{}", entity.name(), entity.id())
}
