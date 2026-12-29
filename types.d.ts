import type { z } from "zod";

export type StatusType = "stable" | "experimental";

export interface IMCPTool {
  name: string;
  description: string;
  enabled: boolean;
  status: StatusType;
  /** Heading the tool is listed under when the user turns tools on or off. */
  category: string;
  /** The user turned the tool off in the plugin settings, whatever the editor state. */
  turnedOff: boolean;
  /** Owning plugin id for tools contributed by another Blockbench plugin; absent for built-in tools. */
  plugin?: string;
}

export interface IMCPPrompt {
  name: string;
  description: string;
  arguments: z.ZodRawShape;
  enabled: boolean;
  status: StatusType;
}

export interface IMCPResource {
  name: string;
  description: string;
  uriTemplate: string;
}
