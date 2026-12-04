"""Excel-export av körjournalen (openpyxl)."""

from __future__ import annotations

import io

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .model import MONTHS, Report

HEAD_FILL = PatternFill("solid", fgColor="E8EDF2")
BOLD = Font(bold=True)

TRIP_COLS = [
    ("Resa-ID", 8), ("Datum", 11), ("Starttid", 8), ("Sluttid", 8), ("Mätarställning start", 12),
    ("Mätarställning slut", 12), ("Mätarställning beräknad", 10), ("Km", 8), ("GPS-km", 8), ("Trängselskatt (kr)", 10),
    ("Startadress", 36), ("Slutadress", 36), ("Typ", 12), ("Syfte/ärende", 30), ("Kund/företag", 24),
    ("Kontaktperson", 18), ("Besöksadress", 28), ("Förare", 14), ("Anteckningar", 30),
]


def _header(ws, cols, row=1):
    for i, (name, width) in enumerate(cols, 1):
        c = ws.cell(row=row, column=i, value=name)
        c.font = BOLD
        c.fill = HEAD_FILL
        c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.freeze_panes = ws.cell(row=row + 1, column=1)


def _trip_sheet(ws, rows):
    _header(ws, TRIP_COLS)
    for r in rows:
        ws.append([r.trip_id, r.date, r.start_time, r.end_time, r.odometer_start, r.odometer_end,
                   "ja" if r.odometer_estimated else "", r.distance_km, r.gps_distance_km, r.toll_sek, r.start_address,
                   r.end_address, r.classification, r.purpose, r.customer, r.contact, r.visit_address,
                   r.driver, r.notes])
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = Alignment(vertical="top", wrap_text=isinstance(c.value, str) and len(c.value) > 30)
        for idx in (4, 5):
            row[idx].number_format = "0"
        for idx in (7, 8):
            row[idx].number_format = "0.0"
    ws.auto_filter.ref = ws.dimensions


def render_xlsx(r: Report) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Sammanställning"
    info = [
        ("Körjournal", r.period_label),
        ("Registreringsnummer", r.registration),
        ("Fordon", r.vehicle),
        ("Företag", r.company),
        ("Kalenderår", r.year),
        ("Mätarställning årets början (km)", r.odometer_year_start),
        ("Mätarställning årets slut (km)", r.odometer_year_end),
        ("Utskriven", r.generated),
        (None, None),
        ("Tjänsteresor (km)", r.summary["business_km"]),
        ("Privatresor (km)", r.summary["private_km"]),
        ("Ej klassificerade (km)", r.summary["unclassified_km"]),
        ("Totalt (km)", r.summary["total_km"]),
        ("Antal resor", r.summary["trips"]),
        (None, None),
        ("Trängselskatt tjänsteresor (kr)", r.summary["business_toll"]),
        ("Trängselskatt privatresor (kr)", r.summary["private_toll"]),
        ("Trängselskatt ej klassificerade (kr)", r.summary["unclassified_toll"]),
        ("Trängselskatt totalt (kr)", r.summary["total_toll"]),
    ]
    odo = r.summary.get("odometer") or {}
    if odo.get("odometer_km") is not None:
        info += [("Körsträcka enligt mätare (km)", odo["odometer_km"]),
                 ("Differens mätare − registrerat (km)", odo["difference_km"])]
    for k, v in info:
        ws.append([k, v])
        if k:
            ws.cell(row=ws.max_row, column=1).font = BOLD
    ws.column_dimensions["A"].width = 36
    ws.column_dimensions["B"].width = 24

    if r.months:
        ws.append([])
        start = ws.max_row + 1
        cols = [("Månad", 14), ("Tjänst km", 12), ("Privat km", 12), ("Ej klass. km", 12), ("Totalt km", 12), ("Resor", 8), ("Trängselskatt kr", 14)]
        for i, (name, _) in enumerate(cols, 1):
            c = ws.cell(row=start, column=i, value=name)
            c.font = BOLD
            c.fill = HEAD_FILL
        for m in r.months:
            ws.append([MONTHS[m["month"] - 1].capitalize(), m["business_km"], m["private_km"],
                       m["unclassified_km"], m["total_km"], m["trips"], m["total_toll"]])

    if r.month is None:
        _trip_sheet(wb.create_sheet("Alla resor"), r.rows)
        for m in range(1, 13):
            mrows = [row for row in r.rows if int(row.date[5:7]) == m]
            if mrows:
                _trip_sheet(wb.create_sheet(MONTHS[m - 1].capitalize()), mrows)
    else:
        _trip_sheet(wb.create_sheet("Resor"), r.rows)

    wa = wb.create_sheet("Ändringslogg")
    _header(wa, [("Tidpunkt", 17), ("Objekt", 14), ("ID", 7), ("Fält", 22), ("Tidigare värde", 36),
                 ("Nytt värde", 36), ("Orsak", 28)])
    for a in r.audit:
        wa.append([a["local_ts"], a["entity"], a["entity_id"], a["field_label"], a["old_value"],
                   a["new_value"], a["reason"]])

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
