/// <reference types="blockbench-types" />
import type { FormElementOptions, InputFormConfig } from "blockbench-types/generated/interface/form";
import type { z } from "zod";
import { getZodTypeMeta } from "@/ui/schemaField";
import { getAllToolDefinitions } from "@/lib/factories";

type IFormElementOptions = FormElementOptions;

/**
 * Converts a Zod schema to Blockbench InputFormConfig
 */
function zodSchemaToFormConfig(
  inputSchema: Record<string, z.ZodType>
): InputFormConfig {
  const formConfig: InputFormConfig = {};

  for (const [fieldName, zodType] of Object.entries(inputSchema)) {
    const meta = getZodTypeMeta(zodType);

    const fieldConfig: IFormElementOptions = {
      label: `${fieldName}${meta.isOptional ? "" : " *"}`,
      description: meta.description || `Parameter: ${fieldName}`,
      type: meta.type,
    };

    // Set default/placeholder
    if (meta.defaultValue !== undefined) {
      if (meta.type === "textarea") {
        fieldConfig.value = JSON.stringify(meta.defaultValue, null, 2);
      } else {
        fieldConfig.value = meta.defaultValue;
      }
    }

    // Handle placeholder from description
    if (meta.description) {
      fieldConfig.placeholder = meta.description;
    }

    // Handle enum options
    if (meta.enumValues) {
      fieldConfig.options = {};
      for (const val of meta.enumValues) {
        fieldConfig.options[val] = val;
      }
    }

    // Handle number constraints
    if (meta.min !== undefined) fieldConfig.min = meta.min;
    if (meta.max !== undefined) fieldConfig.max = meta.max;

    // Arrays and objects get textarea with larger height
    if (meta.type === "textarea") {
      fieldConfig.height = 100;
      if (meta.jsonType === "array") {
        fieldConfig.placeholder = tl("mcp.dialog.json_array_placeholder");
        fieldConfig.value = fieldConfig.value ?? "[]";
      } else if (meta.jsonType === "object" && !meta.isOptional) {
        fieldConfig.placeholder = tl("mcp.dialog.json_object_placeholder");
        fieldConfig.value = fieldConfig.value ?? "{}";
      }
    }

    formConfig[fieldName] = fieldConfig;
  }

  return formConfig;
}

/**
 * Parses form result values back to proper types based on schema
 */
function parseFormResult(
  formResult: Record<string, unknown>,
  inputSchema: Record<string, z.ZodType>
): Record<string, unknown> {
  const parsed: Record<string, unknown> = {};

  for (const [fieldName, zodType] of Object.entries(inputSchema)) {
    const value = formResult[fieldName];
    const meta = getZodTypeMeta(zodType);

    // Skip empty optional fields
    if (meta.isOptional && (value === "" || value === undefined || value === null)) {
      continue;
    }

    // Parse based on type
    if (meta.type === "textarea" && typeof value === "string") {
      try {
        parsed[fieldName] = JSON.parse(value);
      } catch {
        parsed[fieldName] = value;
      }
    } else if (meta.type === "number" && typeof value === "string") {
      parsed[fieldName] = parseFloat(value);
    } else {
      parsed[fieldName] = value;
    }
  }

  return parsed;
}

let resultDialog: Dialog | null = null;

/**
 * Shows the result of a tool execution
 */
function showResultDialog(toolName: string, result: unknown, isError: boolean) {
  const resultStr = typeof result === "string"
    ? result
    : JSON.stringify(result, null, 2);

  resultDialog?.hide();

  resultDialog = new Dialog({
    id: "mcp_tool_result",
    title: tl("mcp.dialog.result_title", [toolName]),
    width: 600,
    lines: [
      `<pre style="
        background: var(--color-back);
        padding: 12px;
        border-radius: 4px;
        overflow: auto;
        max-height: 400px;
        white-space: pre-wrap;
        word-break: break-word;
        color: ${isError ? "var(--color-error)" : "var(--color-text)"};
        font-family: var(--font-code);
        font-size: 12px;
      ">${escapeHtml(resultStr)}</pre>`,
    ],
    singleButton: true,
    buttons: [tl("mcp.dialog.close")],
  });

  resultDialog.show();
}

/**
 * Escapes HTML special characters
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

let currentDialog: Dialog | null = null;

/**
 * Opens a dialog to test an MCP tool
 */
export function openToolTestDialog(toolName: string) {
  const toolDefs = getAllToolDefinitions();
  const toolDef = toolDefs[toolName];

  if (!toolDef) {
    Blockbench.showQuickMessage(tl("mcp.dialog.tool_not_found", [toolName]), 2000);
    return;
  }

  // Close any existing dialog
  currentDialog?.hide();

  const formConfig = zodSchemaToFormConfig(toolDef.inputSchema);
  const hasFields = Object.keys(formConfig).length > 0;

  currentDialog = new Dialog({
    id: "mcp_tool_test",
    title: toolDef.title || toolName,
    width: 500,
    form: hasFields ? formConfig : undefined,
    lines: hasFields
      ? undefined
      : [`<p style="color: var(--color-subtle_text); font-style: italic;">${tl("mcp.dialog.no_parameters")}</p>`],
    buttons: [tl("mcp.dialog.run_tool"), tl("mcp.dialog.copy_input"), tl("mcp.dialog.cancel")],
    confirmIndex: 0,
    cancelIndex: 2,
    onButton(buttonIndex: number) {
      // Handle "Copy Input" button (index 1)
      if (buttonIndex === 1) {
        // @ts-ignore - 'this' refers to the Dialog instance
        const dialog = this as Dialog;
        const formResult = dialog.getFormResult() ?? {};
        const args = hasFields ? parseFormResult(formResult, toolDef.inputSchema) : {};

        const jsonData = JSON.stringify({
          tool: toolName,
          arguments: args,
        }, null, 2);

        // Copy to clipboard
        navigator.clipboard.writeText(jsonData).then(() => {
          Blockbench.showQuickMessage(tl("mcp.dialog.input_copied"), 1500);
        }).catch(() => {
          Blockbench.showQuickMessage(tl("mcp.dialog.copy_failed"), 1500);
        });

        // Return false to keep dialog open
        return false;
      }
    },
    onConfirm(formResult: Record<string, unknown>) {
      // Dialog callbacks must return synchronously; the async work runs detached.
      void (async () => {
        const args = hasFields ? parseFormResult(formResult, toolDef.inputSchema) : {};

        // Show loading message
        Blockbench.showQuickMessage(tl("mcp.dialog.running_tool"), 1000);

        try {
          const validatedArgs = await toolDef.parameterSchema.parseAsync(args);
          const result = await toolDef.execute(validatedArgs);

          // Format result for display
          let displayResult: unknown;
          if (typeof result === "string") {
            displayResult = result;
          } else if (result && typeof result === "object" && "content" in result) {
            const content = (result as { content: Array<{ type: string; text?: string; data?: string }> }).content;
            displayResult = content.map((c) => {
              if (c.type === "text") return c.text;
              if (c.type === "image") return `[Image: ${c.data?.slice(0, 50)}...]`;
              return JSON.stringify(c);
            }).join("\n");
          } else {
            displayResult = result;
          }

          showResultDialog(toolName, displayResult, false);
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          showResultDialog(toolName, `Error: ${errorMessage}`, true);
        }
      })();
    },
  });

  currentDialog.show();
}

/**
 * Gets tool info for display in UI
 */
export function getToolInfo(toolName: string): {
  name: string;
  title: string;
  description: string;
  parameterCount: number;
} | null {
  const toolDefs = getAllToolDefinitions();
  const toolDef = toolDefs[toolName];

  if (!toolDef) return null;

  return {
    name: toolName,
    title: toolDef.title,
    description: toolDef.description,
    parameterCount: Object.keys(toolDef.inputSchema).length,
  };
}
