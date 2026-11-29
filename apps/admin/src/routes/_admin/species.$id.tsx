import { createFileRoute } from "@tanstack/react-router";
import SpeciesFormPage from "../../features/species/SpeciesFormPage";

export const Route = createFileRoute("/_admin/species/$id")({ component: SpeciesFormPage });
