/// <reference types="blockbench-types" />
/**
 * Dialog behind Settings > General > Manage MCP tools: every registered tool,
 * grouped by category, with a switch each. It reads the live registry, so tools
 * need no entry here, and changes apply to connected clients immediately.
 *
 * @module
 */
import type { IMCPTool } from "@/types";
import { setToolsTurnedOn, tools, TOOL_REGISTRY_CHANGED } from "@/lib/factories";

/** Tools of one category, as the dialog lists them. */
export interface IToolGroup {
  category: string;
  tools: IMCPTool[];
  /** How many of `tools` the user left on. */
  on: number;
}

/**
 * Groups tools by category, both sorted by name.
 *
 * @param list - Registered tools.
 * @param search - Text that a tool's name, description or category must contain; empty keeps all.
 */
export function groupTools(list: readonly IMCPTool[], search = ""): IToolGroup[] {
  const needle = search.trim().toLowerCase();
  const groups = new Map<string, IMCPTool[]>();
  list
    .filter(tool => [tool.name, tool.description, tool.category].some(text => text.toLowerCase().includes(needle)))
    .toSorted((first, second) => first.name.localeCompare(second.name))
    .forEach(tool => {
      const group = groups.get(tool.category);
      if (group) group.push(tool);
      else groups.set(tool.category, [tool]);
    });
  return [...groups]
    .map(([category, members]) => ({ category, tools: members, on: members.filter(tool => !tool.turnedOff).length }))
    .toSorted((first, second) => first.category.localeCompare(second.category));
}

const template = /* html */ `
  <div class="mcp-tool-manager">
    <p class="mcp-tool-manager__intro">{{tl('mcp.tool_manager.intro')}}</p>
    <div class="mcp-tool-manager__bar">
      <input type="search" class="dark_bordered" v-model="search"
        :placeholder="tl('mcp.filter.tools_placeholder')" :aria-label="tl('mcp.filter.tools_placeholder')">
      <button type="button" :disabled="!groups.length" @click="setAll(true)">{{tl(searching ? 'mcp.tool_manager.shown_on' : 'mcp.tool_manager.all_on')}}</button>
      <button type="button" :disabled="!groups.length" @click="setAll(false)">{{tl(searching ? 'mcp.tool_manager.shown_off' : 'mcp.tool_manager.all_off')}}</button>
    </div>
    <p class="mcp-tool-manager__count" role="status">{{tl('mcp.tool_manager.count', [onCount, tools.length])}}</p>
    <div class="mcp-tool-manager__groups">
      <details v-for="group in groups" :key="group.category" :open="searching">
        <summary>
          <input type="checkbox" :checked="group.on === group.tools.length"
            :indeterminate.prop="group.on > 0 && group.on < group.tools.length"
            :aria-label="group.category" @click.stop @change="setTools(group.tools, $event.target.checked)">
          <span>{{group.category}}</span>
          <span class="mcp-tool-manager__group-count">{{group.on}}/{{group.tools.length}}</span>
        </summary>
        <label v-for="tool in group.tools" :key="tool.name" class="mcp-tool-manager__tool" :title="tool.name">
          <input type="checkbox" :checked="!tool.turnedOff" @change="setTools([tool], $event.target.checked)">
          <span>{{tool.description}}</span>
          <i v-if="tool.status === 'experimental'" class="material-icons" aria-hidden="true"
            :title="tl('mcp.status.experimental_tooltip')">science</i>
          <code>{{tool.name}}</code>
        </label>
      </details>
      <p v-if="!groups.length" class="mcp-tool-manager__count">{{tl('mcp.tools.no_match')}}</p>
    </div>
  </div>`;

let dialog: Dialog | undefined;
let stopListening: (() => void) | undefined;

/** Copies, so the dialog re-renders from one snapshot per registry change. */
function snapshot(): IMCPTool[] {
  return Object.values(tools).map(tool => ({ ...tool }));
}

/** Closes the dialog and releases its registry listener. Call from uiTeardown(). */
export function toolManagerTeardown(): void {
  stopListening?.();
  stopListening = undefined;
  dialog?.hide();
  dialog = undefined;
}

/** Opens the dialog, replacing one that is already open. */
export function openToolManagerDialog(): void {
  toolManagerTeardown();
  dialog = new Dialog({
    id: "mcp_tool_manager",
    title: tl("mcp.settings.tools_name"),
    icon: "checklist",
    width: 640,
    singleButton: true,
    buttons: [tl("mcp.dialog.close")],
    component: {
      data: () => ({ tools: snapshot(), search: "" }),
      mounted() {
        // @ts-ignore - Vue component context
        const vm = this;
        const refresh = (): void => { vm.tools = snapshot(); };
        document.addEventListener(TOOL_REGISTRY_CHANGED, refresh);
        stopListening = () => document.removeEventListener(TOOL_REGISTRY_CHANGED, refresh);
      },
      computed: {
        searching(): boolean {
          // @ts-ignore - Vue component context
          return Boolean(this.search.trim());
        },
        groups(): IToolGroup[] {
          // @ts-ignore - Vue component context
          return groupTools(this.tools, this.search);
        },
        onCount(): number {
          // @ts-ignore - Vue component context
          return this.tools.filter((tool: IMCPTool) => !tool.turnedOff).length;
        },
      },
      methods: {
        tl(key: string, variables?: string | number | (string | number)[]): string {
          return tl(key, variables);
        },
        setTools(list: IMCPTool[], on: boolean): void {
          if (!setToolsTurnedOn(list.map(tool => tool.name), on)) {
            Blockbench.showQuickMessage(tl("mcp.tool_manager.save_failed"), 4000);
          }
        },
        /** Applies to the tools the search currently shows. */
        setAll(on: boolean): void {
          // @ts-ignore - Vue component context
          const shown: IToolGroup[] = this.groups;
          // @ts-ignore - Vue component context
          this.setTools(shown.flatMap(group => group.tools), on);
        },
      },
      template,
    },
  });
  dialog.show();
}
