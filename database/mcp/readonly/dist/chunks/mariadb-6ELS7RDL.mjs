#!/usr/bin/env node
// database-readonly MCP server, bundled by build.mjs — do not edit; edit the sources and run npm run build.
// sources: 5f8de6bbbb61daf2
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
import {
  checkQuery,
  createMysql
} from "./chunk-73IJCUCZ.mjs";
import "./chunk-DYUILNND.mjs";

// vendors/mariadb.mjs
var mariadb_default = (cfg) => createMysql(cfg, "mariadb");
export {
  checkQuery,
  mariadb_default as default
};
