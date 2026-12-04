import { createFileRoute } from "@tanstack/react-router";
import SpeciesListPage from "../../features/species/SpeciesListPage";

export const Route = createFileRoute("/_admin/species/")({ component: SpeciesListPage });
