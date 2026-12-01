//! Les loaders de mods pris en charge, et ce que chacun implique (nom, mods Modrinth compatibles).

use anyhow::{Result, bail};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Loader {
    Vanilla,
    Fabric,
    Quilt,
    Forge,
    NeoForge,
}

impl Loader {
    pub fn parse(s: &str) -> Result<Self> {
        Ok(match s {
            "" | "vanilla" => Loader::Vanilla,
            "fabric" => Loader::Fabric,
            "quilt" => Loader::Quilt,
            "forge" => Loader::Forge,
            "neoforge" => Loader::NeoForge,
            other => bail!("unknown loader: {other}"),
        })
    }

    /// Nom enregistré dans instance.json
    pub fn id(self) -> &'static str {
        match self {
            Loader::Vanilla => "vanilla",
            Loader::Fabric => "fabric",
            Loader::Quilt => "quilt",
            Loader::Forge => "forge",
            Loader::NeoForge => "neoforge",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Loader::Vanilla => "Vanilla",
            Loader::Fabric => "Fabric",
            Loader::Quilt => "Quilt",
            Loader::Forge => "Forge",
            Loader::NeoForge => "NeoForge",
        }
    }

    /// Loaders Modrinth dont les mods marchent ici (Quilt charge aussi les mods Fabric).
    pub fn modrinth(self) -> &'static [&'static str] {
        match self {
            Loader::Vanilla => &[],
            Loader::Fabric => &["fabric"],
            Loader::Quilt => &["quilt", "fabric"],
            Loader::Forge => &["forge"],
            Loader::NeoForge => &["neoforge"],
        }
    }

    pub fn has_mods(self) -> bool {
        self != Loader::Vanilla
    }

    /// Le pack de performance (Sodium, Lithium…) n'existe que côté Fabric / Quilt.
    pub fn uses_perf_pack(self) -> bool {
        matches!(self, Loader::Fabric | Loader::Quilt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        for l in [Loader::Vanilla, Loader::Fabric, Loader::Quilt, Loader::Forge, Loader::NeoForge] {
            assert_eq!(Loader::parse(l.id()).unwrap(), l);
        }
        assert!(Loader::parse("rift").is_err());
        assert_eq!(Loader::Quilt.modrinth(), ["quilt", "fabric"]);
    }
}
