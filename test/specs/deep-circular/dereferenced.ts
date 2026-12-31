import { dereferencedName } from "../deep/dereferenced.js";
import { circularSchema } from "./parsed.js";

export default circularSchema(dereferencedName, () => dereferencedName, true);
