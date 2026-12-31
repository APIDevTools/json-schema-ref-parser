import { bundledName } from "../deep/bundled.js";
import { circularSchema } from "./parsed.js";

const path = "#/definitions/name";
export default circularSchema(bundledName(path), () => ({ $ref: path }));
