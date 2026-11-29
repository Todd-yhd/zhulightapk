// 最小 JSON Schema 校验器（只覆盖 zhl-plugin/1 用到的关键字）
// 不引第三方依赖：壳层零依赖是本项目的硬约束。
'use strict';

const TYPES = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
};

function typeOk(want, v) {
  const list = Array.isArray(want) ? want : [want];
  return list.some((t) => (TYPES[t] ? TYPES[t](v) : false));
}

/**
 * @param {object} schema
 * @param {any} value
 * @param {object} root 用于解析 $ref（只支持 #/definitions/xxx 与本文件内联）
 * @returns {Array<{path:string, message:string}>}
 */
function validate(schema, value, root = schema, path = '') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return errors;

  // ---- $ref ----
  if (schema.$ref) {
    const m = /^#\/definitions\/(.+)$/.exec(schema.$ref);
    if (m && root.definitions && root.definitions[m[1]]) {
      return validate(root.definitions[m[1]], value, root, path);
    }
    return errors;
  }

  // ---- const / enum ----
  if (schema.const !== undefined && value !== schema.const) {
    errors.push({ path, message: `必须是 ${JSON.stringify(schema.const)}` });
    return errors;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push({ path, message: `必须是以下之一：${schema.enum.join(' / ')}` });
    return errors;
  }

  // ---- type ----
  if (schema.type && !typeOk(schema.type, value)) {
    errors.push({ path, message: `类型应为 ${[].concat(schema.type).join('|')}` });
    return errors;
  }

  // ---- oneOf ----
  if (schema.oneOf) {
    const ok = schema.oneOf.some((s) => validate(s, value, root, path).length === 0);
    if (!ok) errors.push({ path, message: '不符合任何一个允许的形状' });
    return errors;
  }

  // ---- 字符串 ----
  if (typeof value === 'string') {
    const len = [...value].length;
    if (schema.minLength !== undefined && len < schema.minLength) {
      errors.push({ path, message: `至少 ${schema.minLength} 个字符` });
    }
    if (schema.maxLength !== undefined && len > schema.maxLength) {
      errors.push({ path, message: `最多 ${schema.maxLength} 个字符` });
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push({ path, message: `格式不匹配 ${schema.pattern}` });
    }
  }

  // ---- 数值 ----
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push({ path, message: `不能小于 ${schema.minimum}` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push({ path, message: `不能大于 ${schema.maximum}` });
    }
  }

  // ---- 数组 ----
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({ path, message: `至少 ${schema.minItems} 项` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push({ path, message: `最多 ${schema.maxItems} 项` });
    }
    if (schema.items) {
      value.forEach((v, i) => errors.push(...validate(schema.items, v, root, `${path}[${i}]`)));
    }
  }

  // ---- 对象 ----
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push({ path: path ? `${path}.${key}` : key, message: '必填' });
    }
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) {
      errors.push({ path, message: `至少 ${schema.minProperties} 个字段` });
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          errors.push({ path: path ? `${path}.${key}` : key, message: '不认识的字段' });
        }
      }
    }
    // propertyNames：校验键名本身
    if (schema.propertyNames) {
      for (const key of Object.keys(value)) {
        const e = validate(schema.propertyNames, key, root, path ? `${path}.${key}` : key);
        if (e.length) errors.push({ path: path ? `${path}.${key}` : key, message: `键名不允许：${e[0].message}` });
      }
    }
    for (const [key, sub] of Object.entries(props)) {
      if (key in value) errors.push(...validate(sub, value[key], root, path ? `${path}.${key}` : key));
    }
    // additionalProperties 是对象 schema 时，对所有额外键校验
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      for (const key of Object.keys(value)) {
        if (key in props) continue;
        errors.push(...validate(schema.additionalProperties, value[key], root, path ? `${path}.${key}` : key));
      }
    }
  }

  return errors;
}

module.exports = { validate };
