#!/usr/bin/env node
// database-readonly MCP server, bundled by build.mjs — do not edit; edit the sources and run npm run build.
// sources: 1503b5f74c807236
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
import {
  checkQuery,
  createMysql
} from "./chunk-YBOT526G.mjs";
import "./chunk-B4YZFVI4.mjs";

// vendors/mariadb.mjs
var mariadb_default = (cfg) => createMysql(cfg, "mariadb");
export {
  checkQuery,
  mariadb_default as default
};
