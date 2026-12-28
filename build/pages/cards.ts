export interface IToolDocEntry {
  name: string;
  title: string;
  description: string;
  status: string;
  category: string;
  annotations: {
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    readOnlyHint?: boolean;
    openWorldHint?: boolean;
  };
  parameters: object;
}

export interface IPromptDocEntry {
  deprecated?: boolean;
  name: string;
  title: string;
  description: string;
  status: string;
  arguments: object | null;
}

export interface IResourceDocEntry {
  name: string;
  title: string;
  description: string;
  uriTemplate: string;
}

export interface IDocOutput {
  version: string;
  generatedAt: string;
  tools: IToolDocEntry[];
  prompts: IPromptDocEntry[];
  resources: IResourceDocEntry[];
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function slugify(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function getTypeLabel(schema: Record<string, unknown>): string {
  if (schema.enum) return (schema.enum as string[]).map((v) => `"${v}"`).join(" | ");
  if (schema.anyOf) return (schema.anyOf as Record<string, unknown>[]).map(getTypeLabel).join(" | ");
  if (schema.oneOf) return (schema.oneOf as Record<string, unknown>[]).map(getTypeLabel).join(" | ");
  if (schema.type === "array") {
    const items = schema.items as Record<string, unknown> | undefined;
    return items ? `${getTypeLabel(items)}[]` : "array";
  }
  if (schema.type === "object" && schema.additionalProperties) {
    const valType = getTypeLabel(schema.additionalProperties as Record<string, unknown>);
    return `Record<string, ${valType}>`;
  }
  if (schema.type) return schema.type as string;
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  return "unknown";
}

function statusBadge(status: string): string {
  const cls = status === "stable" ? "badge-stable" : "badge-experimental";
  return `<span class="badge ${cls}">${status}</span>`;
}

function annotationBadges(annotations: IToolDocEntry["annotations"]): string {
  const badges: string[] = [];
  if (annotations.destructiveHint) {
    badges.push('<span class="badge badge-destructive">destructive</span>');
  }
  if (annotations.readOnlyHint) {
    badges.push('<span class="badge badge-readonly">read-only</span>');
  }
  if (annotations.openWorldHint) {
    badges.push('<span class="badge badge-openworld">open-world</span>');
  }
  return badges.join("");
}

function renderParameterRow(
  name: string,
  prop: Record<string, unknown>,
  required: boolean
): string {
  const typeLabel = getTypeLabel(prop);
  const description = (prop.description as string) ?? "";
  const defaultVal = prop.default !== undefined ? JSON.stringify(prop.default) : "";
  const constraints: string[] = [];

  if (prop.minimum !== undefined) constraints.push(`min: ${prop.minimum}`);
  if (prop.maximum !== undefined) constraints.push(`max: ${prop.maximum}`);
  if (prop.minLength !== undefined) constraints.push(`minLength: ${prop.minLength}`);
  if (prop.maxLength !== undefined) constraints.push(`maxLength: ${prop.maxLength}`);
  if (prop.minItems !== undefined) constraints.push(`minItems: ${prop.minItems}`);
  if (prop.maxItems !== undefined) constraints.push(`maxItems: ${prop.maxItems}`);

  const reqSpan = required
    ? '<span class="param-required">required</span>'
    : '<span class="param-optional">optional</span>';

  const meta = [
    defaultVal ? `(default: <code>${escapeHtml(defaultVal)}</code>)` : "",
    constraints.length ? `[${constraints.join(", ")}]` : "",
  ].filter(Boolean).join(" ");

  return `<tr role="row">
      <th class="col-name" scope="row" role="rowheader">${escapeHtml(name)}</th>
      <td class="col-type" role="cell">${escapeHtml(typeLabel)}</td>
      <td role="cell">${reqSpan}</td>
      <td class="col-desc" role="cell">${escapeHtml(description)}${meta ? ` <span class="param-meta">${meta}</span>` : ""}</td>
    </tr>`;
}

function renderParametersTable(params: Record<string, unknown>, label: string): string {
  const properties = (params.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((params.required ?? []) as string[]);

  if (Object.keys(properties).length === 0) {
    return '<p class="empty-params">No parameters</p>';
  }

  const rows = Object.entries(properties)
    .map(([name, prop]) => renderParameterRow(name, prop, required.has(name)))
    .join("");

  // Preserve table navigation in VoiceOver when narrow layouts use CSS grid for rows.
  return `<table class="param-table" role="table" aria-label="${escapeHtml(label)}">
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader">Name</th>
          <th scope="col" role="columnheader">Type</th>
          <th scope="col" role="columnheader">Required</th>
          <th scope="col" role="columnheader">Description</th>
        </tr>
      </thead>
      <tbody role="rowgroup">${rows}</tbody>
    </table>`;
}

export function renderToolCard(tool: IToolDocEntry): string {
  const schema = tool.parameters as Record<string, unknown>;
  const innerSchema =
    ((schema.definitions as Record<string, unknown> | undefined)?.[tool.name] as Record<string, unknown>) ??
    schema;

  return `<div id="tool-${tool.name}" class="card tool-card">
      <div class="card-header">
        <h3 class="card-name"><a href="#tool-${tool.name}">${escapeHtml(tool.name)}</a></h3>
        <div class="card-badges">
          ${statusBadge(tool.status)}
          ${annotationBadges(tool.annotations)}
        </div>
      </div>
      ${tool.title !== tool.name ? `<p class="card-title">${escapeHtml(tool.title)}</p>` : ""}
      <p class="card-desc">${escapeHtml(tool.description)}</p>
      <div class="overflow-x">
        ${renderParametersTable(innerSchema, `Parameters for ${tool.name}`)}
      </div>
    </div>`;
}

export function renderPromptCard(prompt: IPromptDocEntry): string {
  const argsHtml = prompt.arguments
    ? renderParametersTable(
        ((prompt.arguments as Record<string, unknown>).definitions as Record<string, Record<string, unknown>> | undefined)?.[prompt.name] ??
        prompt.arguments as Record<string, unknown>,
        `Arguments for ${prompt.name}`
      )
    : '<p class="empty-params">No arguments</p>';

  return `<div class="card">
      <div class="card-header">
        <h3 class="card-name">${escapeHtml(prompt.name)}</h3>
        <div class="card-badges">${statusBadge(prompt.deprecated ? "deprecated" : prompt.status)}</div>
      </div>
      ${prompt.title !== prompt.name ? `<p class="card-title">${escapeHtml(prompt.title)}</p>` : ""}
      <p class="card-desc">${escapeHtml(prompt.description)}</p>
      <div class="overflow-x">${argsHtml}</div>
    </div>`;
}

export function renderResourceCard(resource: IResourceDocEntry): string {
  return `<div class="card">
      <div class="card-header">
        <h3 class="card-name">${escapeHtml(resource.name)}</h3>
      </div>
      ${resource.title !== resource.name ? `<p class="card-title">${escapeHtml(resource.title)}</p>` : ""}
      <p class="uri-template">${escapeHtml(resource.uriTemplate)}</p>
      <p class="card-desc">${escapeHtml(resource.description)}</p>
    </div>`;
}
