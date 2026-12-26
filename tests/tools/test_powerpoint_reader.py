"""Text extraction from tables, grouped shapes and speaker notes in .pptx files."""

import asyncio

import pytest

pptx = pytest.importorskip("pptx")
from pptx.util import Inches

from agenticx.knowledge.readers.powerpoint_reader import PowerPointReader
from agenticx.tools import document_text


@pytest.fixture
def deck():
    return pptx.Presentation()


def _add_slide(deck, title):
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    slide.shapes.title.text = title
    return slide


def _add_textbox(shapes, text):
    box = shapes.add_textbox(Inches(1), Inches(1), Inches(2), Inches(1))
    box.text_frame.text = text
    return box


def _add_table(slide, rows):
    frame = slide.shapes.add_table(
        len(rows), len(rows[0]), Inches(1), Inches(2), Inches(6), Inches(2)
    )
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            frame.table.cell(r, c).text = text
    return frame


def _read(deck, tmp_path, **options):
    path = tmp_path / "deck.pptx"
    deck.save(str(path))
    return asyncio.run(PowerPointReader(**options).read(path))[0].content


def test_table_rows_are_read_in_slide_order(deck, tmp_path):
    slide = _add_slide(deck, "Revenue")
    _add_table(slide, [["Region", "2026"], ["North", "120"], ["", ""], ["South", ""]])
    _add_textbox(slide.shapes, "Source: finance")
    _add_slide(deck, "Next steps")

    assert _read(deck, tmp_path) == (
        "=== 幻灯片 1 ===\nRevenue\nRegion | 2026\nNorth | 120\nSouth | \nSource: finance"
        "\n\n=== 幻灯片 2 ===\nNext steps"
    )


def test_merged_table_cells_keep_the_columns_aligned(deck, tmp_path):
    slide = _add_slide(deck, "Plan")
    table = _add_table(
        slide, [["Region", "Sales", ""], ["", "Q1", "Q2"], ["North", "5", "7"]]
    ).table
    table.cell(0, 0).merge(table.cell(1, 0))
    table.cell(0, 1).merge(table.cell(0, 2))

    content = _read(deck, tmp_path)
    assert content.endswith("Plan\nRegion | Sales | \n | Q1 | Q2\nNorth | 5 | 7")


def test_empty_table_and_group_add_nothing(deck, tmp_path):
    slide = _add_slide(deck, "Title")
    _add_table(slide, [["", ""], ["", ""]])
    slide.shapes.add_group_shape()

    assert _read(deck, tmp_path) == "=== 幻灯片 1 ===\nTitle"


def test_nested_groups_are_read_in_slide_order(deck, tmp_path):
    slide = _add_slide(deck, "Architecture")
    outer = slide.shapes.add_group_shape()
    _add_textbox(outer.shapes, "Client")
    inner = outer.shapes.add_group_shape()
    _add_textbox(inner.shapes, "Gateway")
    _add_textbox(inner.shapes, "Worker")
    _add_textbox(outer.shapes, "Storage")
    _add_textbox(slide.shapes, "Footer")

    content = _read(deck, tmp_path)
    assert content.endswith("Architecture\nClient\nGateway\nWorker\nStorage\nFooter")


def test_table_inside_a_group_is_read(deck, tmp_path):
    slide = _add_slide(deck, "Limits")
    group = slide.shapes.add_group_shape()
    _add_textbox(group.shapes, "Per user")
    frame = _add_table(slide, [["Plan", "Seats"], ["Team", "25"]])
    group._element.append(frame._element)

    assert _read(deck, tmp_path).endswith("Limits\nPer user\nPlan | Seats\nTeam | 25")


def test_notes_page_without_a_text_placeholder(deck, tmp_path):
    first = _add_slide(deck, "First")
    notes = first.notes_slide
    placeholder = notes.notes_placeholder._element
    placeholder.getparent().remove(placeholder)
    assert notes.notes_text_frame is None
    _add_slide(deck, "Second").notes_slide.notes_text_frame.text = "Say hello"
    _add_slide(deck, "Third")

    assert _read(deck, tmp_path, include_slide_numbers=False) == (
        "First\n\nSecond\n备注: Say hello\n\nThird"
    )


def test_arabic_table_and_group_reach_document_text(deck, tmp_path, monkeypatch):
    slide = _add_slide(deck, "تقرير المبيعات")
    _add_table(slide, [["المنطقة", "المبيعات"], ["النجف", "١٢٠"]])
    group = slide.shapes.add_group_shape()
    _add_textbox(group.shapes, "المرحلة الأولى")
    path = tmp_path / "deck.pptx"
    deck.save(str(path))
    monkeypatch.setattr(
        document_text.LiteParseAdapter, "is_available", staticmethod(lambda: False)
    )

    assert asyncio.run(document_text.read_document_text(path)) == (
        "=== 幻灯片 1 ===\nتقرير المبيعات\nالمنطقة | المبيعات\nالنجف | ١٢٠\nالمرحلة الأولى"
    )
