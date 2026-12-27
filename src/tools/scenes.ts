import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Context, Document, EDIT, READ, REPLACE, defineTool, editScene, loadScene, modArg, openScene, overwrite, page, pageArgs, sceneArg, selector, vec3 } from "../context.js";
import { ToolError } from "../errors.js";
import { addEntity, checkEntity, duplicateEntity, findEntities, moveEntity, sceneTree, selectOne, summarize, transformEntity, updateEntity } from "../scene.js";
import { parseXml, pathOf, removeElement, serializeNode } from "../xml.js";

const at = { mod: modArg, file: sceneArg };

export function registerSceneTools(server: McpServer, ctx: Context): void {
  defineTool(server, "get_scene_tree", {
    title: "Scene outline",
    description: "Show a scene or prefab as an indented outline with paths, names, tags, positions and files. Start here, then narrow down with under or find_entities.",
    input: { ...at, under: selector.optional(), depth: z.number().int().min(0).max(50).default(3), max_lines: z.number().int().min(1).max(2000).default(300) },
    annotations: READ,
  }, (a) => {
    const { text, ...counts } = sceneTree(loadScene(ctx, a.mod, a.file), a);
    return new Document({ file: a.file, ...counts }, text);
  });

  defineTool(server, "find_entities", {
    title: "Find entities",
    description: 'Search a scene by type (body, vox, light, trigger, location, vehicle...), name, tag, or attribute value. All given filters must match. Example: attribute "file" with value_contains "door".',
    input: {
      ...at,
      type: z.string().optional(),
      name_contains: z.string().optional(),
      tag: z.string().optional().describe('Teardown tag, "key" or "key=value".'),
      attribute: z.string().optional(),
      value_contains: z.string().optional(),
      under: selector.optional(),
      limit: z.number().int().min(1).max(500).default(50),
      offset: z.number().int().min(0).default(0),
    },
    annotations: READ,
  }, (a) => findEntities(loadScene(ctx, a.mod, a.file), a));

  defineTool(server, "get_entity", {
    title: "Read an entity",
    description: "Show one entity's XML, including its children.",
    input: { ...at, entity: selector },
    annotations: READ,
  }, (a) => {
    const el = selectOne(loadScene(ctx, a.mod, a.file), a.entity);
    const xml = serializeNode(el);
    const cut = xml.length > 50_000;
    return new Document({ ...summarize(el), line: el.line, ...(cut ? { truncated: "Only the first 50000 characters are shown. Use get_scene_tree with under." } : {}) }, cut ? xml.slice(0, 50_000) : xml);
  });

  defineTool(server, "add_entity", {
    title: "Add an entity",
    description:
      'Add an entity to a scene. Either give type and attributes, e.g. type "light", attributes {"type":"cone","pos":"0 3 0","color":"1 1 1"}, or give xml for something with children, e.g. <body dynamic="true"><vox file="MOD/vox/crate.vox"/></body>. Positions are relative to the parent. Values are checked before anything is written.',
    input: {
      ...at,
      type: z.string().optional(),
      attributes: z.record(z.string(), z.string()).optional(),
      xml: z.string().optional(),
      parent: selector.optional().describe("Entity to put it in. Default: the scene root."),
      index: z.number().int().min(0).optional().describe("Position among the parent's children, from 0. Default: last."),
    },
    annotations: EDIT,
  }, (a) => editScene(ctx, a, !!a.parent?.path, (doc) => addEntity(doc, a)));

  defineTool(server, "update_entity", {
    title: "Change entity properties",
    description: 'Set or remove attributes of one entity, e.g. set {"tags":"target heavy=3","dynamic":"true"}. To change tags, give the full new list.',
    input: { ...at, entity: selector, set: z.record(z.string(), z.string()).optional(), unset: z.array(z.string()).optional() },
    annotations: EDIT,
  }, (a) =>
    editScene(ctx, a, !!a.entity.path, (doc) => {
      const el = selectOne(doc, a.entity);
      return { ...updateEntity(doc, el, a), entity: summarize(el) };
    }));

  defineTool(server, "transform_entity", {
    title: "Move or rotate an entity",
    description: "Set an entity's position (metres, y is up) or rotation (degrees around x, y, z), or change them by an offset. Relative to its parent, as in the file. rotate_by adds to each angle, which equals a true rotation only when turning around one axis.",
    input: { ...at, entity: selector, pos: vec3.optional(), rot: vec3.optional(), move_by: vec3.optional(), rotate_by: vec3.optional() },
    annotations: EDIT,
  }, (a) =>
    editScene(ctx, a, !!a.entity.path, (doc) => {
      const el = selectOne(doc, a.entity);
      return { path: pathOf(el), ...transformEntity(el, a) };
    }));

  defineTool(server, "move_entity", {
    title: "Move to another parent",
    description: "Move an entity, with its children, under another parent. pos and rot are kept as written, so it shifts in the world if the two parents are placed differently.",
    input: { ...at, entity: selector, parent: selector, index: z.number().int().min(0).optional() },
    annotations: EDIT,
  }, (a) => editScene(ctx, a, !!(a.entity.path || a.parent.path), (doc) => moveEntity(doc, selectOne(doc, a.entity), a.parent, a.index)));

  defineTool(server, "duplicate_entity", {
    title: "Duplicate an entity",
    description: "Copy an entity with its children, one or more times. With offset, each copy is moved that much further than the last. Names and tags are copied too.",
    input: { ...at, entity: selector, count: z.number().int().min(1).max(200).default(1), offset: vec3.optional() },
    annotations: EDIT,
  }, (a) => editScene(ctx, a, !!a.entity.path, (doc) => duplicateEntity(doc, selectOne(doc, a.entity), a)));

  defineTool(server, "remove_entity", {
    title: "Remove an entity",
    description: "Delete an entity and everything inside it from a scene. Returns the removed XML.",
    input: { ...at, entity: selector },
    annotations: REPLACE,
  }, (a) =>
    editScene(ctx, a, !!a.entity.path, (doc) => {
      const el = selectOne(doc, a.entity);
      const path = pathOf(el);
      const xml = serializeNode(el);
      removeElement(el);
      return { removed: path, xml: xml.length > 5000 ? `${xml.slice(0, 5000)}... (${xml.length} characters)` : xml };
    }));

  defineTool(server, "read_scene_xml", {
    title: "Read scene XML",
    description: "Read the raw XML of a scene or prefab by lines. Large scenes come in parts: continue from next_line.",
    input: { ...at, ...pageArgs },
    annotations: READ,
  }, (a) => page(a.file, ctx.store.read(openScene(ctx, a.mod, a.file)), a.start_line, a.max_lines));

  defineTool(server, "write_scene_xml", {
    title: "Write scene XML",
    description: "Create a scene or prefab file, or replace all of an existing one. For small changes use the entity tools, which leave the rest of the file untouched. An existing file must have been read first.",
    input: { mod: modArg, file: z.string().describe('Such as "main.xml" or "prefab/door.xml".'), xml: z.string().describe("The complete file, with a <scene> or <prefab> root.") },
    annotations: REPLACE,
  }, (a) => {
    const file = openScene(ctx, a.mod, a.file);
    const doc = parseXml(a.xml);
    if (!["scene", "prefab", "group"].includes(doc.root.tag)) throw new ToolError(`A scene file needs a <scene> or <prefab> root, not <${doc.root.tag}>.`);
    const { errors, warnings } = checkEntity(doc.root);
    const notes = [...errors, ...warnings];
    return { file: file.rel, ...overwrite(ctx, file, a.xml), problems: notes.slice(0, 20).map((n) => `Line ${n.line}: ${n.message}`), more_problems: Math.max(0, notes.length - 20) };
  });
}
