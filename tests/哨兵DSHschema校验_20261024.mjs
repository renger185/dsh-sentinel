/**
 * 哨兵 · DSH schema 校验器 · 常驻自测（2026-10-24 20:4x）
 *
 * ⛔ 这条自测是为了**钉死一个真实的坑**：
 *   桥接层注册同名工具 schedule_create 时，输出 schema 写错 ⇒
 *   **DSH 的注册器直接拒收** ⇒ 覆盖没生效 ⇒
 *   **要等boss重启 DSH 才发现**（今天因此让boss重启了三次）。
 *
 *   栽了两次：
 *   ① { type: 'json' } ⇒ 「schema.type must be one of object/array/...」
 *   ② property 里写 
equired: true ⇒ 「...required is not supported on type boolean」
 *
 * ✅ 这里的校验器**是从 DSH 自己的 dsh-tools 源码里抠出来的**
 *    （ssertSupportedJsonSchema ＋ 它的全部依赖）⇒ **跟 DSH 真家伙同一套规矩**。
 *    ⇒ schema 写错，在这条自测里就红，**不用重启**。
 *
 * 怎么跑：node <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\哨兵DSHschema校验_20261024.mjs
 */
class HarnessError extends Error { constructor(msg){ super(msg); this.name=this.constructor.name; } }

function isJsonValue(v){ if(v===null)return true; const t=typeof v;
 if(t==='string'||t==='boolean')return true; if(t==='number')return Number.isFinite(v);
 if(Array.isArray(v))return v.every(isJsonValue);
 if(t==='object'){const pr=Object.getPrototypeOf(v); if(pr!==Object.prototype&&pr!==null)return false; return Object.values(v).every(isJsonValue);} return false; }
function assertNever(x){ throw new Error('unexpected '+x); }
function checkSchemaNode(root, rootPath, violations, seen) {
	const tasks = [{
		kind: "enter",
		node: root,
		path: rootPath
	}];
	for (let task = tasks.pop(); task !== void 0; task = tasks.pop()) {
		if (task.kind === "leave") {
			seen.delete(task.node);
			continue;
		}
		if (task.kind === "one-of-tail") {
			for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(task.node, key)) violations.push(`${task.path}.${key} is not supported beside oneOf`);
			continue;
		}
		if (task.kind === "object-tail") {
			checkObjectSchemaTail(task.node, task.path, task.properties, violations);
			continue;
		}
		const { node, path } = task;
		if (!isJsonSchemaRecord(node)) {
			violations.push(`${path} must be a schema object`);
			continue;
		}
		if (seen.has(node)) {
			violations.push(`${path} is circular`);
			continue;
		}
		seen.add(node);
		tasks.push({
			kind: "leave",
			node
		});
		for (const key of Object.keys(node)) {
			if (CONSTRAINT_KEYWORDS.has(key)) continue;
			if (ANNOTATION_KEYWORDS.has(key)) {
				try {
					if (!isJsonValue(node[key])) violations.push(`${path}.${key} annotation must be lossless JSON data`);
				} catch {
					violations.push(`${path}.${key} annotation must be lossless JSON data`);
				}
				continue;
			}
			violations.push(`${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`);
		}
		if (Object.hasOwn(node, "description") && typeof node.description !== "string") violations.push(`${path}.description must be a string`);
		if (Object.hasOwn(node, "title") && typeof node.title !== "string") violations.push(`${path}.title must be a string`);
		const hasType = Object.hasOwn(node, "type");
		const hasOneOf = Object.hasOwn(node, "oneOf");
		if (hasType && hasOneOf) {
			violations.push(`${path} cannot declare both type and oneOf`);
			continue;
		}
		if (!hasType && !hasOneOf) {
			for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
			continue;
		}
		if (hasOneOf) {
			const oneOf = node.oneOf;
			tasks.push({
				kind: "one-of-tail",
				node,
				path
			});
			if (!isPlainJsonArray(oneOf) || oneOf.length < 2) violations.push(`${path}.oneOf must be an array of at least two schemas`);
			else for (let index = oneOf.length - 1; index >= 0; index--) tasks.push({
				kind: "enter",
				node: oneOf[index],
				path: `${path}.oneOf[${index}]`
			});
			continue;
		}
		const type = node.type;
		if (typeof type !== "string" || !SCHEMA_TYPES.includes(type)) {
			violations.push(Array.isArray(type) ? `${path}.type must be a single type string (type arrays are not supported)` : `${path}.type must be one of ${SCHEMA_TYPES.join("/")}`);
			continue;
		}
		const schemaType = type;
		for (const [key, types] of Object.entries({
			properties: ["object"],
			required: ["object"],
			additionalProperties: ["object"],
			items: ["array"],
			enum: [
				"string",
				"number",
				"integer",
				"boolean",
				"null"
			],
			const: [
				"string",
				"number",
				"integer",
				"boolean",
				"null"
			]
		})) if (Object.hasOwn(node, key) && !types.includes(schemaType)) violations.push(`${path}.${key} is not supported on type "${schemaType}"`);
		switch (schemaType) {
			case "object": {
				const properties = Object.hasOwn(node, "properties") ? node.properties : void 0;
				tasks.push({
					kind: "object-tail",
					node,
					path,
					properties
				});
				if (Object.hasOwn(node, "properties")) if (!isJsonSchemaRecord(properties)) violations.push(`${path}.properties must be an object of schemas`);
				else {
					const entries = Object.entries(properties);
					for (let index = entries.length - 1; index >= 0; index--) {
						const entry = entries[index];
						/* v8 ignore next -- the loop is bounded by the captured entry count. */
						if (entry === void 0) continue;
						tasks.push({
							kind: "enter",
							node: entry[1],
							path: `${path}.properties.${entry[0]}`
						});
					}
				}
				break;
			}
			case "array":
				if (Object.hasOwn(node, "items")) tasks.push({
					kind: "enter",
					node: node.items,
					path: `${path}.items`
				});
				break;
			case "string":
			case "number":
			case "integer":
			case "boolean":
			case "null": {
				const hasEnum = Object.hasOwn(node, "enum");
				const allowed = hasEnum ? node.enum : void 0;
				const enumValid = isPlainJsonArray(allowed) && allowed.length > 0 && allowed.every((entry) => scalarMatches(schemaType, entry));
				if (hasEnum && !enumValid) violations.push(`${path}.enum must be a non-empty array of ${schemaType} values`);
				const hasConst = Object.hasOwn(node, "const");
				const declaredConst = hasConst ? node.const : void 0;
				const constValid = scalarMatches(schemaType, declaredConst);
				if (hasConst) {
					if (!constValid) violations.push(`${path}.const must be a ${schemaType} value`);
					else if (enumValid && !allowed.includes(declaredConst)) violations.push(`${path}.const must be one of ${path}.enum when both are declared`);
				}
				break;
			}
			/* v8 ignore next -- schemaType was narrowed from the closed SCHEMA_TYPES table above. */
			default: assertNever(schemaType, "JsonSchemaType");
		}
	}
}
function checkObjectSchemaTail(node, path, properties, violations) {
	const hasRequired = Object.hasOwn(node, "required");
	const required = hasRequired ? node.required : void 0;
	if (hasRequired) if (!isPlainJsonArray(required) || required.some((entry) => typeof entry !== "string")) violations.push(`${path}.required must be an array of strings`);
	else {
		const declared = isJsonSchemaRecord(properties) ? properties : {};
		for (const key of required) if (!Object.hasOwn(declared, key)) violations.push(`${path}.required names "${key}" which is not in properties`);
	}
	if (Object.hasOwn(node, "additionalProperties") && typeof node.additionalProperties !== "boolean") violations.push(`${path}.additionalProperties must be a boolean`);
}
function isJsonSchemaRecord(value) {
	return isPlainJsonRecord(value) && hasOnlyEnumerableStringKeys(value);
}
function isPlainJsonRecord(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	try {
		const prototype = Object.getPrototypeOf(value);
		return prototype === null || typeof prototype === "object" && isIntrinsicObjectPrototype(prototype);
	} catch {
		return false;
	}
}
function hasOnlyEnumerableStringKeys(value) {
	try {
		return Reflect.ownKeys(value).every((key) => typeof key === "string" && Object.prototype.propertyIsEnumerable.call(value, key));
	} catch {
		return false;
	}
}
function assertSupportedJsonSchema(schema) {
	const violations = [];
	checkSchemaNode(schema, "schema", violations, /* @__PURE__ */ new Set());
	if (violations.length > 0) throw new JsonSchemaError(violations);
}
function isPlainJsonArray(value) {
	if (!Array.isArray(value)) return false;
	try {
		if (!hasPlainArrayPrototype(value) || Reflect.ownKeys(value).length !== value.length + 1) return false;
		for (let index = 0; index < value.length; index++) if (!Object.hasOwn(value, index)) return false;
		return true;
	} catch {
		return false;
	}
}
function hasPlainArrayPrototype(value) {
	const prototype = Object.getPrototypeOf(value);
	if (!Array.isArray(prototype) || !hasIntrinsicConstructor(prototype, "Array")) return false;
	const objectPrototype = Object.getPrototypeOf(prototype);
	return typeof objectPrototype === "object" && objectPrototype !== null && isIntrinsicObjectPrototype(objectPrototype);
}
function hasIntrinsicConstructor(prototype, name) {
	const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
	if (typeof constructor !== "function") return false;
	try {
		return constructor.name === name && constructor.prototype === prototype && Function.prototype.toString.call(constructor) === `function ${name}() { [native code] }`;
	} catch {
		return false;
	}
}
function isIntrinsicObjectPrototype(value) {
	return Object.getPrototypeOf(value) === null && hasIntrinsicConstructor(value, "Object");
}
function scalarMatches(type, value) {
	switch (type) {
		case "string": return typeof value === "string";
		case "number": return isJsonNumber(value);
		case "integer": return isJsonNumber(value) && Number.isInteger(value);
		case "boolean": return typeof value === "boolean";
		case "null": return value === null;
		/* v8 ignore next -- JsonSchemaScalarType is closed; this retains compile-time exhaustiveness. */
		default: return assertNever(type, "JsonSchemaType");
	}
}

const CONSTRAINT_KEYWORDS = new Set([
	"type",
	"oneOf",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const"
]);
const ANNOTATION_KEYWORDS = new Set([
	"description",
	"title",
	"default",
	"examples"
]);
const SCHEMA_TYPES = [
	"object",
	"array",
	"string",
	"number",
	"integer",
	"boolean",
	"null"
];
const ONE_OF_SIBLING_KEYWORDS = [
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const"
];


const JsonSchemaError = class extends HarnessError {
	/** Individual schema violations in walk order. */
	violations;
	constructor(violations) {
		super(`unsupported JSON schema: ${violations.join("; ")}`, "UNSUPPORTED_SCHEMA");
		this.name = "JsonSchemaError";
		this.violations = violations;
	}
}

const __good = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', description: '任务建成没有。' },
    text: { type: 'string', description: '建好了/没建成的说明（人话）。' },
    error: { type: 'string', description: '没建成的原因（人话，说明该改用什么）。' },
    taskId: { type: 'string', description: '建出来的哨兵任务名。' },
  },
}

let pass = 0, fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++; fails.push(name + (detail ? ' -> ' + detail : '')); return false
}
function expectValid(name, schema) {
  try { assertSupportedJsonSchema(schema); check(name, true) }
  catch (e) { check(name, false, String(e.message).slice(0, 200)) }
}
function expectInvalid(name, schema, mustContain) {
  try { assertSupportedJsonSchema(schema); check(name, false, '竟然通过了（应该被拒）') }
  catch (e) {
    const msg = String(e.message)
    check(name, mustContain ? msg.indexOf(mustContain) >= 0 : true, msg.slice(0, 160))
  }
}

// ① 我的输出 schema 必须合法
expectValid('哨兵桥接层的输出 schema 合法', __good)

// ② 复现今天栽的两个坑（对照组：证明校验器是真的在干活）
expectInvalid('坑① type=json 会被拒（复现线上错误）', { type: 'json' }, 'schema.type must be one of')
expectInvalid('坑② property 里写 required 会被拒',
  { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
  'is not supported on type')

// ③ 参数 schema 也要合法（官方同名覆盖要求参数对得上）
const CREATE_PARAMETERS_SRC = {
  prompt: {
    type: 'string',
    required: true,
    description: 'Reminder content to present when the target becomes due.',
  },
  title: {
    type: 'string',
    required: true,
    description: 'Concise task name in the user\'s language, at most 120 characters.',
  },
  after_seconds: {
    type: 'number',
    description: 'Delay in whole seconds.',
  },
  every_seconds: {
    type: 'number',
    description: 'Fixed-rate interval in whole seconds.',
  },
  daily: {
    type: 'object',
    additionalProperties: false,
    description: 'Every day at a local time.',
    properties: {
      time: { type: 'string', required: true, description: 'HH:mm:ss with optional fractional digits.' },
      time_zone: { type: 'string', required: true, description: 'UTC or IANA Area/Location.' },
    },
  },
  weekly: {
    type: 'object',
    additionalProperties: false,
    description: 'Every week on the given local weekdays.',
    properties: {
      weekdays: {
        type: 'array',
        required: true,
        description: 'Weekday numbers, 1=Monday through 7=Sunday.',
        items: { type: 'number' },
      },
      time: { type: 'string', required: true, description: 'HH:mm:ss with optional fractional digits.' },
      time_zone: { type: 'string', required: true, description: 'UTC or IANA Area/Location.' },
    },
  },
  at: {
    type: 'object',
    additionalProperties: false,
    description: 'One specific moment.',
    properties: {
      timestamp: { type: 'string', required: true, description: 'RFC 3339 timestamp.' },
      time_zone: { type: 'string', required: true, description: 'UTC or IANA Area/Location.' },
    },
  },
  cron: {
    type: 'object',
    additionalProperties: false,
    description: 'Cron expression with a timezone.',
    properties: {
      expression: { type: 'string', required: true, description: 'Cron expression.' },
      time_zone: { type: 'string', required: true, description: 'UTC or IANA Area/Location.' },
    },
  },
}
// ③ 参数规格：**不走 schema 校验**（DSH 的 parameters 是它自己的格式，
//    只有 output 才走 assertSupportedJsonSchema）⇒ 这里只查「跟官方同款形状」。
{
  const P = CREATE_PARAMETERS_SRC
  check('参数规格有 title', !!(P && P.title))
  check('参数规格有 prompt', !!(P && P.prompt))
  check('参数的 title 是 {type,required,description} 同款形状',
    !!(P && P.title && P.title.type === 'string' && P.title.required === true && typeof P.title.description === 'string'))
  check('参数不含 output 那种 schema 根字段（additionalProperties 等）',
    !(P && ('additionalProperties' in P)))
}

// ④ 变异测试：把 type 改坏 ⇒ 必须被拒（证明尺子有牙齿）
expectInvalid('变异：type 改成数组 ⇒ 被拒', { type: ['object', 'null'] }, 'single type string')
expectInvalid('变异：用了不支持的关键字 ⇒ 被拒',
  { type: 'object', pattern: 'x' }, 'not a supported keyword')

console.log('')
console.log('='.repeat(60))
console.log('通过 ' + pass + ' 条 / 失败 ' + fail + ' 条')
if (fail) {
  console.log('')
  for (const f of fails) console.log('  x ' + f)
  process.exit(1)
}
console.log('OK - all passed')
