import {LlmError} from '@deepseek-ai/dsh-llm'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const annotations = new Set(['description','title','default','examples','$comment'])

function isParameterMap(raw) {
  // 参数本身也可能叫 type、description 或 properties，按关键字的值形状识别完整 JSON Schema。
  if (typeof raw.type === 'string' || Array.isArray(raw.type) || typeof raw.$ref === 'string' ||
      Array.isArray(raw.anyOf) || Array.isArray(raw.oneOf) || Array.isArray(raw.allOf) ||
      Array.isArray(raw.required) || typeof raw.additionalProperties === 'boolean' || record(raw.additionalProperties)) return false
  if (record(raw.properties) && Object.values(raw.properties).every(value => record(value) || typeof value === 'boolean')) return false
  if (['$defs','definitions','patternProperties','dependentSchemas','$schema','$id','const','enum','not'].some(key => Object.hasOwn(raw,key))) return false
  return Object.values(raw).every(record)
}

// 部分 DSH 工具直接提交参数表，另一些已编译成 JSON Schema；工具执行器接收的最外层始终是参数对象。
export function modelToolParameters(raw) {
  if (!record(raw)) throw new LlmError('DSH 工具参数声明缺少可用的对象结构。', 'INVALID_REQUEST')
  const root = isParameterMap(raw) ? {type:'object',properties:raw} : {type:'object', ...raw}
  let definition = 'dsh_any_json', usesAny = false
  while (Object.hasOwn(root.$defs ?? {}, definition)) definition += '_'
  const ref = {'$ref': '#/$defs/' + definition}
  function anyValue(schema) {
    usesAny = true
    return {...schema, ...ref}
  }
  function visit(value) {
    if (value === true) return anyValue({})
    if (value === false) return {allOf:[{type:'string'},{type:'number'}]}
    if (!record(value)) return value
    const node = {...value}
    if (node.type === 'json') delete node.type
    if (Object.keys(node).every(key => annotations.has(key))) return anyValue(node)
    if (record(node.properties)) {
      const required = new Set(Array.isArray(node.required) ? node.required : [])
      node.properties = Object.fromEntries(Object.entries(node.properties).map(([key, schema]) => {
        if (!record(schema) || typeof schema.required !== 'boolean') return [key,visit(schema)]
        const {required: mandatory, ...field} = schema
        if (mandatory) required.add(key)
        return [key,visit(field)]
      }))
      if (required.size) node.required = [...required]
    }
    if (Object.hasOwn(node,'items')) node.items = visit(node.items)
    else if (node.type === 'array' || Array.isArray(node.type) && node.type.includes('array')) node.items = anyValue({})
    if (record(node.additionalProperties)) node.additionalProperties = visit(node.additionalProperties)
    for (const name of ['anyOf','oneOf','allOf','prefixItems']) {
      if (Array.isArray(node[name])) node[name] = node[name].map(visit)
    }
    for (const name of ['$defs','definitions']) {
      if (record(node[name])) node[name] = Object.fromEntries(Object.entries(node[name]).map(([key,child])=>[key,visit(child)]))
    }
    return node
  }
  const schema = visit(root)
  if (usesAny) {
    // Codex 会擦掉只有 description 的节点，并把没写 items 的数组默认为字符串数组。
    // 显式描述任意 JSON，数组递归引用自身，对象允许附加属性，保留原执行器接受的所有值。
    schema.$defs = {...schema.$defs, [definition]: {anyOf: [
      {type:'null'},{type:'boolean'},{type:'number'},{type:'string'},
      {type:'object',properties:{},additionalProperties:true},{type:'array',items:ref},
    ]}}
  }
  return schema
}
