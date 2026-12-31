# @heroiclands/content-language-server

## 0.2.11

### Patch Changes

Update package-build to 25.13.34.

Update package-build to 25.13.35.

Update the file headers to 2027.

## 0.2.10

### Patch Changes

**Editor features**

- The editor index rebuilds in the background, so the editor answers at once and after every save, and image recipes whose masters are in the art archives share one log line.

**Editor features**

- The document outline shows the open note’s title, including titles supplied by the content index.

## 0.2.9

### Patch Changes

**Editor features**

- Authors in VS Code now see every resolved wikilink, embed and frontmatter Address underlined as a link, whether or not its label contains a space.

## 0.2.8

### Patch Changes

**Editor features**

- Authors of projects with image recipes or artwork archives now get checked links, and an unavailable index says why in each finding.

## 0.2.7

### Patch Changes

**Editor features**

- Authors who place the cursor on the label of a wikilink, such as `the Mahanodi`, now go to the note and find its references.

## 0.2.6

### Patch Changes

**Editor features**

- Editors that start the server with `--stdio`, as vscode-languageclient does, now get a running server instead of a usage error.

## 0.2.5

### Patch Changes

**Editor features**

- Completion and symbol search find a note's alternate names again with current content indexes, from every language the note lists.

## 0.2.4

### Patch Changes

- Anchor completion in a wikilink offers a note's sections and leaves out its events, and a wikilink that names an event is reported as an error, matching the build.

## 0.2.3

### Patch Changes

## 0.2.2

### Patch Changes

Address completion identifies exact name and alias matches so editors can preserve the intended link text.

## 0.2.1

### Patch Changes

Address completion works when an editor automatically inserts the closing brackets of a wikilink.

## 0.2.0

### Minor Changes

**Editor navigation**

- Unqualified links complete and open readable notes; image embeds complete and open systemless assets.
- Explicit systems keep game documents selectable when they share a note with readable content.

### Patch Changes

Complete content links and Address fields from saved notes, with name and alias search and an unambiguous Address for each selection.

Workspace symbol search can narrow results by name, shortcode, note type, tag, or configured package.

Open notes show reference errors for broken links, embeds, anchors, and declared Address fields while typing.

## 0.1.1

### Patch Changes

Search and follow notes across configured content projects, and find authored references to them.
