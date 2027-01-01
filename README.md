# AgentBoard

Pages you and your coding agent (Claude Code, Codex, Cursor) write and draw on together, on your computer.

- **Pages** are like a page in a textbook: Notion-style text in a fixed-width column with margins either side, and drawings in between the paragraphs. Switch to annotating to circle or underline words, scribble in the margin or mark up a drawing: annotations sit on top, pinned to the exact words or drawing they're on, and move with them when you edit.
- **Markdown files** open as pages too. Mark up `PLAN.md` like a printed draft: the text is the file, your ink is saved beside it, and when your agent rewrites the file each mark finds its words again.
- **Boards** are infinite whiteboards for big diagrams.

The agent reads a page top to bottom with each of your marks listed under the line it belongs to, answers with notes in the margin beside the exact words, edits the text, and draws into sketch areas.

## Run it

You need Node 22, 24, or 26 and newer.

```bash
npx @soham1234/agentboard             # start it and open the browser
npx @soham1234/agentboard PLAN.md     # mark up a markdown file
```

Boards are saved as JSON in `~/.agentboard/pages/` (change it with `AGENTBOARD_DIR`). The port is `AGENTBOARD_PORT` (default 7420). The server only listens on 127.0.0.1.

## Connect an agent

Your agent runs AgentBoard's MCP server, which starts the board by itself if it isn't running.

Claude Code:

```bash
claude mcp add agentboard --scope user -- npx -y @soham1234/agentboard mcp
```

Cursor (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "agentboard": { "command": "npx", "args": ["-y", "@soham1234/agentboard", "mcp"] } } }
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.agentboard]
command = "npx"
args = ["-y", "@soham1234/agentboard", "mcp"]
```

The app's **Connect an agent** button shows these too.

### Agent tools

| Tool | What it does |
|---|---|
| `read_page` | Pages: the text with block ids, and each mark listed under its line (circles, underlines, highlights, margin notes, arrows). Boards: shapes and connections. Diagrams get a flow analysis: every path through the flow and the gaps (unlabeled or missing branches, dangling arrows, loops, dead ends) |
| `view_page` | A PNG of the page or board, for handwriting and sketches |
| `edit_text` | Insert, replace or delete blocks of a page with markdown |
| `draw` | Add boxes, decisions, components, notes and arrows by id; laid out automatically. On a page it goes into a sketch area |
| `update_elements` / `delete_elements` | Change or remove marks and shapes by id |
| `add_note` | Pin a question in the margin beside quoted words (which get highlighted), or next to a shape |
| `wait_for_user` | Wait until you press **Hand to agent**, then get your message and the board |
| `wait_for_changes` | Follow along while you draw |
| `open_file` | Open a markdown file for review and read every mark on it, with file line numbers |
| `open_board`, `list_pages`, `create_page` | Board management |

## Writing on a page

Type as in Notion: `#` headings, `-` lists, `[]` to-dos, `>` quotes, ``` code. Type `/` for blocks, including **Sketch area** and **Mermaid diagram**.

To draw, pick a tool (keys work when the cursor isn't in the text; Esc or V goes back to writing):

| Key | Tool |
|---|---|
| P / H / E | Pen / highlighter / eraser |
| R / O / D / A | Box / circle / decision / arrow |
| T / S | Text on the page / margin note |

Strokes, circles and boxes drawn over words attach to those words. Anything else attaches to the paragraph beside it.

### Draw or annotate

With a drawing tool picked, a switch at the bottom of the page chooses between two modes. Tab flips it.

| | Draw (the default) | Annotate |
|---|---|---|
| What it's for | Sketching as part of the page | Commenting on what's already there |
| Space | The drawing takes the lines it's on. Text there moves below it | Sits on top. Nothing moves |
| Follows | Its place between the paragraphs | The exact words or drawing it's on |
| Pen colour | Dark | Red |

The highlighter and margin notes are always annotations. Going back to writing (Esc, or the arrow tool) puts the pen back in Draw.

After drawing, just type: the text goes on the line under the drawing, and the pen stays selected so you can keep alternating. Text never shares a line with a drawing: clicking one, or typing with it selected, puts the cursor underneath. Press Esc first if you want a letter key to pick a tool instead. Click (or tap with the pen) anywhere else to put the cursor there, including well below the last line. Undoing or erasing a drawing gives its lines back.

## Marking up a markdown file

**Open markdown file** in the sidebar, or have your agent call `open_file`.

- Text you edit is saved to the file. Blocks you don't touch are written back exactly as they were. Tables, HTML and front matter are shown rendered; double-click one to edit its markdown.
- Ink and drawings are saved in `.agentboard/<name>.ink.json` next to the file. Commit that folder to share your marks, or add it to `.gitignore`.
- When the file changes on disk, the page follows. Marks stay on their words, including lightly reworded ones ("3 times" to "5 times"). If the words are gone, the mark moves to a side list where you can put it back or clear it.
- If you and your agent edit at the same time, both edits are kept. If you both change the same paragraph, you get both versions, one after the other.

## Drawing on a board

| Key | Tool |
|---|---|
| V / H (or hold Space) | Select / pan |
| P / E | Pen / eraser |
| R / O / D | Box / ellipse / decision |
| A / L | Arrow / line |
| T / S / F | Text / sticky note / frame |
| M / G | Markdown block / mermaid diagram |

- Hover a shape and drag one of its dots to connect it to another shape; drop in empty space to create a new connected shape.
- Select a shape and start typing to label it. Double-click anything to edit it.
- Dashed arrows are read as dependencies or async calls, not steps in the flow.
- ⌘Z / ⇧⌘Z undo and redo, ⌘D duplicates, ⌘]/⌘[ change stacking, ⌘ + scroll or pinch zooms, ⇧1 fits the board.
- Paste mermaid source or markdown to drop it in as a block.

## Develop

```bash
git clone https://github.com/antipr000/agentboard.git && cd agentboard
npm install
npm run dev          # http://localhost:5173, reloads as you edit
npm test
npm run build && npm start
```

To point an agent at your checkout, use `node /path/to/agentboard/dist-node/mcp.js` as the command.

## License

[MIT](LICENSE)
