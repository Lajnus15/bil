"""PDF-körjournal (reportlab), A4 liggande, för utskrift och arkivering."""

from __future__ import annotations

import io
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                TableStyle)

from .model import MONTHS, Report, fmt_km, fmt_kr

_styles = getSampleStyleSheet()
H1 = ParagraphStyle("h1", parent=_styles["Heading1"], fontSize=16, spaceAfter=4)
H2 = ParagraphStyle("h2", parent=_styles["Heading2"], fontSize=11, spaceBefore=8, spaceAfter=4)
BODY = ParagraphStyle("body", parent=_styles["BodyText"], fontSize=8.5, leading=10.5)
CELL = ParagraphStyle("cell", parent=BODY, fontSize=7, leading=8.4)
CELL_B = ParagraphStyle("cellb", parent=CELL, fontName="Helvetica-Bold")
SMALL = ParagraphStyle("small", parent=BODY, fontSize=7, textColor=colors.HexColor("#555555"))

GRID = TableStyle([
    ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#999999")),
    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8edf2")),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("LEFTPADDING", (0, 0), (-1, -1), 2.5),
    ("RIGHTPADDING", (0, 0), (-1, -1), 2.5),
    ("TOPPADDING", (0, 0), (-1, -1), 1.5),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
])


def _p(text, style=CELL) -> Paragraph:
    return Paragraph(escape(str(text or "")).replace("\n", "<br/>"), style)


def render_pdf(r: Report) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=10 * mm, rightMargin=10 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm,
                            title=f"Körjournal {r.registration} {r.period_label}", author=r.company or "Körjournal")

    def on_page(canvas, d):
        canvas.saveState()
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.HexColor("#555555"))
        canvas.drawString(10 * mm, 6 * mm, f"Körjournal {r.registration} – {r.period_label} – utskriven {r.generated}")
        canvas.drawRightString(landscape(A4)[0] - 10 * mm, 6 * mm, f"Sida {d.page}")
        canvas.restoreState()

    story = [Paragraph(f"Körjournal – {escape(r.period_label)}", H1)]
    head = [
        ["Registreringsnummer", r.registration or "–", "Kalenderår", str(r.year)],
        ["Fordon", r.vehicle or "–", "Mätarställning årets början", fmt_km(r.odometer_year_start) + (" km" if r.odometer_year_start is not None else "–")],
        ["Företag", r.company or "–", "Mätarställning årets slut", fmt_km(r.odometer_year_end) + (" km" if r.odometer_year_end is not None else "–")],
    ]
    t = Table([[_p(c, CELL_B if i % 2 == 0 else CELL) for i, c in enumerate(row)] for row in head],
              colWidths=[38 * mm, 80 * mm, 48 * mm, 50 * mm], hAlign="LEFT")
    t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#999999")),
                           ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story += [t, Spacer(1, 4 * mm)]

    s = r.summary
    sum_rows = [["", "Antal resor", "Kilometer", "Trängselskatt kr"],
                ["Tjänsteresor", s["business_trips"], fmt_km(s["business_km"]), fmt_kr(s["business_toll"])],
                ["Privatresor", s["private_trips"], fmt_km(s["private_km"]), fmt_kr(s["private_toll"])],
                ["Ej klassificerade", s["unclassified_trips"], fmt_km(s["unclassified_km"]), fmt_kr(s["unclassified_toll"])],
                ["Totalt", s["trips"], fmt_km(s["total_km"]), fmt_kr(s["total_toll"])]]
    st = Table([[_p(c, CELL_B if i == 0 or j == 0 else CELL) for j, c in enumerate(row)] for i, row in enumerate(sum_rows)],
               colWidths=[40 * mm, 25 * mm, 30 * mm, 30 * mm], hAlign="LEFT")
    st.setStyle(GRID)
    story += [Paragraph("Sammanställning", H2), st]
    if r.unclassified_count:
        story.append(Paragraph(f"Observera: {r.unclassified_count} resa/resor är inte klassificerade.", SMALL))
    if r.incomplete_count:
        story.append(Paragraph(f"Observera: {r.incomplete_count} tjänsteresa/-resor saknar syfte/ärende eller kund/företag.", SMALL))
    if r.open_trips:
        story.append(Paragraph(f"{r.open_trips} pågående resa/resor ingår inte.", SMALL))

    if r.months:
        mrows = [["Månad", "Tjänst km", "Privat km", "Ej klass. km", "Totalt km", "Resor", "Trängselskatt kr"]]
        for m in r.months:
            mrows.append([MONTHS[m["month"] - 1].capitalize(), fmt_km(m["business_km"]), fmt_km(m["private_km"]),
                          fmt_km(m["unclassified_km"]), fmt_km(m["total_km"]), m["trips"], fmt_kr(m["total_toll"])])
        mt = Table([[_p(c, CELL_B if i == 0 else CELL) for c in row] for i, row in enumerate(mrows)],
                   colWidths=[28 * mm, 24 * mm, 24 * mm, 24 * mm, 24 * mm, 16 * mm, 28 * mm], hAlign="LEFT")
        mt.setStyle(GRID)
        story += [Paragraph("Per månad", H2), mt]
        odo = s.get("odometer") or {}
        if odo.get("odometer_km") is not None:
            story.append(Spacer(1, 2 * mm))
            story.append(Paragraph(
                f"Körsträcka enligt mätarställning: {fmt_km(odo['odometer_km'])} km. "
                f"Registrerad körsträcka (GPS/korrigerad): {fmt_km(odo['gps_km'])} km. "
                f"Differens: {fmt_km(odo['difference_km'])} km.", BODY))

    story.append(PageBreak())
    story.append(Paragraph("Resor", H2))
    cols = ["Datum", "Tid", "Mätarst. start", "Mätarst. slut", "Km", "Tull kr", "Startadress", "Slutadress",
            "Typ", "Ärende / syfte", "Företag / kontakt", "Förare", "Anteckningar"]
    widths = [17, 17, 17, 17, 12, 11, 33, 33, 14, 31, 31, 18, 25]
    data = [[_p(c, CELL_B) for c in cols]]
    any_est = False
    for row in r.rows:
        est = "*" if row.odometer_estimated else ""
        any_est = any_est or bool(est)
        km = fmt_km(row.distance_km) + (" (k)" if row.distance_corrected else "")
        company = row.customer
        if row.contact:
            company += f"\n{row.contact}" if company else row.contact
        if row.visit_address:
            company += f"\n{row.visit_address}"
        data.append([_p(row.date), _p(f"{row.start_time}–{row.end_time}"),
                     _p(fmt_km(row.odometer_start, 0) + est), _p(fmt_km(row.odometer_end, 0) + est), _p(km), _p(fmt_kr(row.toll_sek)),
                     _p(row.start_address), _p(row.end_address), _p(row.classification), _p(row.purpose),
                     _p(company), _p(row.driver), _p(row.notes)])
    if len(data) == 1:
        data.append([_p("Inga resor under perioden.")] + [_p("")] * (len(cols) - 1))
    tt = Table(data, colWidths=[w * mm for w in widths], repeatRows=1)
    tt.setStyle(GRID)
    story.append(tt)
    notes = ["(k) = körsträckan har korrigerats manuellt; ursprunglig GPS-sträcka finns i ändringsloggen och rådata."]
    notes.append("Tull = uppskattad trängselskatt (Stockholm/Göteborg) enligt Transportstyrelsens taxor; "
                 "Transportstyrelsens beslut gäller.")
    if any_est:
        notes.insert(0, "* = mätarställningen är beräknad utifrån senast registrerade mätarställning och körsträcka.")
    for n in notes:
        story.append(Paragraph(n, SMALL))

    if r.audit:
        story.append(PageBreak())
        story.append(Paragraph("Ändringslogg", H2))
        story.append(Paragraph("Samtliga manuella ändringar under perioden. Ursprunglig GPS-registrering är oförändrad.", SMALL))
        adata = [[_p(c, CELL_B) for c in ("Tidpunkt", "Objekt", "Fält", "Tidigare värde", "Nytt värde", "Orsak")]]
        for a in r.audit:
            obj = {"trip": "Resa", "odometer": "Mätarställning", "vehicle": "Fordon", "place": "Plats"}.get(a["entity"], a["entity"])
            adata.append([_p(a["local_ts"]), _p(f"{obj} {a['entity_id']}"), _p(a["field_label"]),
                          _p(a["old_value"]), _p(a["new_value"]), _p(a["reason"])])
        at = Table(adata, colWidths=[28 * mm, 26 * mm, 34 * mm, 70 * mm, 70 * mm, 45 * mm], repeatRows=1)
        at.setStyle(GRID)
        story.append(at)

    story.append(Spacer(1, 8 * mm))
    story.append(KeepTogether([
        Paragraph("Intygande", H2),
        Paragraph("Jag intygar att uppgifterna i körjournalen är riktiga.", BODY),
        Spacer(1, 10 * mm),
        Paragraph("Ort och datum: ______________________________ &nbsp;&nbsp;&nbsp; "
                  "Underskrift: ______________________________", BODY),
    ]))
    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    return buf.getvalue()
