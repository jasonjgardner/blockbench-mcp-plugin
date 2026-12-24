import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { skillCacheRoot } from "@/lib/skillSource";
import catalog from "@/skills/catalog.json";

// A fresh checkout runs discovery tests offline. CI always prepares the complete cache first.
export const hasSkillCache = existsSync(resolve(import.meta.dir, "../..", skillCacheRoot(catalog.source)));
