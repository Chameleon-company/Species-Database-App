import { createFileRoute } from "@tanstack/react-router";
import SpeciesImportPage from "../../features/species/SpeciesImportPage";

export const Route = createFileRoute("/_admin/species/import")({ component: SpeciesImportPage });
