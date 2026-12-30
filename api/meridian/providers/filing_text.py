import re
from typing import Any

from lxml import etree, html

from ..models import FilingCell, FilingTable, FilingText

DOCUMENT_BYTES = 2 * 1024**2
MAX_CHARACTERS = 120_000
MAX_BLOCKS = 1_500
MAX_CELLS = 6_000
type Block = FilingText | FilingTable

_SKIP = {
    "head",
    "title",
    "script",
    "noscript",
    "style",
    "template",
    "iframe",
    "object",
    "embed",
    "img",
    "svg",
    "canvas",
    "video",
    "audio",
    "input",
    "select",
    "textarea",
    "ix:header",
    "ix:hidden",
    "ix:references",
    "ix:resources",
    "xbrli:xbrl",
}
_HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
_BREAKS = _HEADINGS | {
    "div",
    "p",
    "article",
    "section",
    "blockquote",
    "br",
    "hr",
    "li",
    "pre",
    "table",
    "tr",
    "td",
    "th",
    "caption",
}
_HIDDEN = re.compile(
    r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b", re.IGNORECASE
)
_BOLD = re.compile(r"font-weight\s*:\s*(?:bold|[6-9]00)\b", re.IGNORECASE)
_SECTION = re.compile(r"^(?:item\s+\d+[a-z]?|part\s+[ivx]+)\b", re.IGNORECASE)


def _span(value: str | None) -> int:
    return int(value) if value and re.fullmatch(r"[1-9][0-9]?|100", value) else 1


class _Full(Exception):
    pass


class _Reader:
    def __init__(self) -> None:
        self.blocks: list[Block] = []
        self.characters = 0
        self.cells = 0
        self.parts: list[str] = []
        self.emphasized = True

    def append(self, text: str | None, bold: bool) -> None:
        if text:
            self.parts.append(text)
            if not bold and text.strip():
                self.emphasized = False

    def flush(self) -> None:
        text = " ".join("".join(self.parts).split())
        heading = len(text) <= 180 and (self.emphasized or _SECTION.match(text))
        self.parts.clear()
        self.emphasized = True
        if not text:
            return
        if len(self.blocks) >= MAX_BLOCKS:
            raise _Full
        left = MAX_CHARACTERS - self.characters
        if len(text) > left:
            if left > 1:
                self.blocks.append(
                    FilingText(kind="paragraph", text=text[: left - 1] + "…")
                )
            raise _Full
        self.characters += len(text)
        self.blocks.append(
            FilingText(kind="heading" if heading else "paragraph", text=text)
        )

    def table(self, node: Any) -> None:
        if len(self.blocks) >= MAX_BLOCKS:
            raise _Full
        table = FilingTable(kind="table", rows=[])
        for tr in node.iter("tr"):
            row = []
            for cell in tr.iterchildren("th", "td"):
                text = " ".join(cell.text_content().split())
                self.cells += 1
                self.characters += len(text)
                if self.cells > MAX_CELLS or self.characters > MAX_CHARACTERS:
                    # Never display a partial number or an incomplete row.
                    raise _Full
                row.append(
                    FilingCell(
                        text=text,
                        header=cell.tag == "th",
                        colSpan=_span(cell.get("colspan")),
                        rowSpan=_span(cell.get("rowspan")),
                    )
                )
            if any(cell.text for cell in row):
                if not table.rows:
                    self.blocks.append(table)
                table.rows.append(row)

    def walk(self, node: Any, emphasized: bool = False) -> None:
        tag = node.tag
        if tag in _BREAKS:
            self.flush()
        # SEC covers often use outer layout tables around actual data tables.
        if tag == "table" and node.find(".//table") is None:
            for caption in node.iterchildren("caption"):
                self.walk(caption, True)
            self.table(node)
            return
        bold = (
            emphasized
            or tag in _HEADINGS
            or tag in ("b", "strong")
            or bool(_BOLD.search(node.get("style", "")))
        )
        self.append(node.text, bold)
        for child in node:
            self.walk(child, bold)
            self.append(child.tail, bold)
        if tag in _BREAKS:
            self.flush()


def reading_blocks(body: bytes) -> tuple[list[Block], bool]:
    truncated = len(body) > DOCUMENT_BYTES
    if truncated:
        # HTML recovery can turn 12,345 into 12. Stop at a complete block
        # outside the unfinished row, even if a cell contains paragraphs.
        lower = body[:DOCUMENT_BYTES].lower()
        start = lower.rfind(b"<tr")
        if start > max(lower.rfind(b"</tr"), lower.rfind(b"</table")):
            lower = lower[:start]
        ends = re.finditer(rb"</(?:p|div|li|h[1-6]|tr|table|pre|blockquote)\s*>", lower)
        body = body[: max((tag.end() for tag in ends), default=0)]
    if not re.search(rb"<(?:html|body|div|p|table|h[1-6])\b", body, re.IGNORECASE):
        return [], truncated
    parser = html.HTMLParser(
        no_network=True, remove_comments=True, remove_pis=True, encoding="utf-8"
    )
    try:
        root = html.document_fromstring(body, parser=parser)
    except etree.ParserError:
        return [], truncated
    for node in list(root.iterdescendants()):
        if (
            node.tag in _SKIP
            or "hidden" in node.attrib
            or node.get("aria-hidden") == "true"
            or _HIDDEN.search(node.get("style", ""))
        ):
            node.drop_tree()
        elif node.tag in _BREAKS:
            # Keep adjacent lines separate in cells without splitting inline numbers.
            node.text = " " + (node.text or "")
            node.tail = " " + (node.tail or "")

    reader = _Reader()
    try:
        reader.walk(root)
        reader.flush()
    except _Full:
        truncated = True
    return reader.blocks, truncated
