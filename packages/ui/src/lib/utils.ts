import { createCn } from "cn/engine";
import tables from "#lib/cn-tables";

/** Class merger that also knows the theme's custom font sizes from globals.css. */
export const cn = createCn(tables);
