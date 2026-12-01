/* eslint-env browser */

"use strict";

console.log("Minimal Macaulay2Web interface");

require("./js/VectorGraphics.js");

import { init } from "./main";

document.addEventListener("DOMContentLoaded", () => init(), false);
