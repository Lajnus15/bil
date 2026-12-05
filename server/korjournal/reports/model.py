"""Gemensam datamodell för rapporter (PDF och Excel).

Innehållet utgår från Skatteverkets rekommendationer för körjournal:
registreringsnummer, kalenderår, mätarställning vid årets början och slut,
och per resa datum, mätarställning vid start och slut, körsträcka, start- och
slutadress, ärende, besökt företag/kontaktperson samt förare.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from ..journal import Journal

CLASS_LABEL = {"business": "Tjänst", "private": "Privat", "unclassified": "Ej klassificerad"}
MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti",
          "september", "oktober", "november", "december"]
FIELD_LABEL = {
    "classification": "Klassificering", "purpose": "Syfte", "customer": "Kund/företag",
    "visit_address": "Besöksadress", "contact": "Kontaktperson", "notes": "Anteckningar", "driver": "Förare",
    "start_address": "Startadress", "end_address": "Slutadress", "odometer_start": "Mätarställning start",
    "odometer_end": "Mätarställning slut", "distance_km_override": "Korrigerad sträcka",
    "value_km": "Mätarställning", "reading_date": "Datum", "note": "Anteckning",
    "registration": "Registreringsnummer", "description": "Fordon", "default_driver": "Standardförare",
    "company": "Företag", "purposes": "Förvalda ärenden", "merged_into": "Ingår i resa", "merged_with": "Sammanslagen med resa",
}


@dataclass
class ReportRow:
    trip_id: int
    date: str
    start_time: str
    end_time: str
    odometer_start: float | None
    odometer_end: float | None
    odometer_estimated: bool
    distance_km: float
    gps_distance_km: float
    distance_corrected: bool
    toll_sek: float
    start_address: str
    end_address: str
    classification: str
    purpose: str
    customer: str
    contact: str
    visit_address: str
    driver: str
    notes: str


@dataclass
class Report:
    title: str
    period_label: str
    year: int
    month: int | None
    registration: str
    vehicle: str
    company: str
    generated: str
    odometer_year_start: float | None
    odometer_year_end: float | None
    rows: list[ReportRow]
    summary: dict
    months: list[dict] = field(default_factory=list)
    audit: list[dict] = field(default_factory=list)
    unclassified_count: int = 0
    incomplete_count: int = 0      # tjänsteresor utan syfte/ärende eller kund/företag
    open_trips: int = 0


def _addr(t: dict, which: str) -> str:
    a = t.get(f"{which}_address")
    if a:
        return a
    p = t[which]
    if p and p.get("lat") is not None:
        return f"{p['lat']:.5f}, {p['lon']:.5f}"
    return ""


# Ärenden där kund/företag inte krävs om inget annat valts under Mer → Förvalda ärenden
# (samma lista som NO_CUSTOMER_PURPOSES i appen).
NO_CUSTOMER_PURPOSES = {"tillfälligt boende", "återresa till bostaden", "återresa efter tjänsteresa",
                        "resa till kontoret", "kontorsarbete"}


def optional_customer_purposes(purposes: str | None) -> set[str]:
    """Syften (gemener) där kund/företag inte krävs, enligt fordonets förvalda ärenden.

    Varje rad: Namn<TAB>Beskrivning<TAB>Kund<TAB>Anteckning<TAB>kund|valfri. Äldre rader utan
    femte kolumnen följer standardlistan."""
    out = set(NO_CUSTOMER_PURPOSES)
    for line in (purposes or "").split("\n"):
        cols = [c.strip() for c in line.split("\t")]
        name = cols[0].lower()
        if not name or len(cols) < 5 or not cols[4]:
            continue
        if cols[4] == "valfri":
            out.add(name)
        else:
            out.discard(name)
    return out


def is_incomplete(t: dict, optional: set[str]) -> bool:
    """Tjänsteresa som saknar syfte, eller kund när syftet kräver det."""
    if t["classification"] != "business":
        return False
    purpose = (t.get("purpose") or "").strip()
    if not purpose:
        return True
    return not (t.get("customer") or "").strip() and purpose.lower() not in optional


def build_report(j: Journal, year: int, month: int | None = None) -> Report:
    start, end = j.period_bounds(year, month)
    trips = sorted(j.list_trips(start, end, limit=100_000), key=lambda t: t["start_ts"])
    closed = [t for t in trips if t["status"] == "closed"]
    est = j.estimate_odometers(year)
    rows = []
    for t in closed:
        s, e = j.local(t["start_ts"]), j.local(t["end_ts"])
        o = est.get(t["id"], {})
        rows.append(ReportRow(
            trip_id=t["id"],
            date=s.strftime("%Y-%m-%d"),
            start_time=s.strftime("%H:%M"),
            end_time=e.strftime("%H:%M") if e else "",
            odometer_start=o.get("start"),
            odometer_end=o.get("end"),
            odometer_estimated=bool(o.get("start_estimated") or o.get("end_estimated")) and o.get("start") is not None,
            distance_km=round(t["distance_km"], 1),
            gps_distance_km=round(t["gps_distance_km"], 1),
            distance_corrected=t["distance_km_override"] is not None,
            toll_sek=t.get("toll_sek") or 0,
            start_address=_addr(t, "start"),
            end_address=_addr(t, "end"),
            classification=CLASS_LABEL[t["classification"]],
            purpose=t["purpose"] or "",
            customer=t["customer"] or "",
            contact=t["contact"] or "",
            visit_address=t["visit_address"] or "",
            driver=t["driver"] or "",
            notes=t["notes"] or "",
        ))
    v = j.get_vehicle()
    optional = optional_customer_purposes(v.get("purposes") if hasattr(v, "get") else v["purposes"])
    summary = j.summary(year, month)
    year_summary = summary if month is None else j.summary(year)
    odo = year_summary.get("odometer", {})
    trip_ids = {t["id"] for t in trips}
    audit = []
    for a in j.audit_entries():
        relevant = (a["entity"] == "trip" and a["entity_id"] in trip_ids) or (
            a["entity"] in ("odometer", "vehicle") and month is None and a["ts"][:4] == str(year))
        if relevant:
            local_ts = j.local(a["ts"])
            audit.append({**a, "local_ts": local_ts.strftime("%Y-%m-%d %H:%M"),
                          "field_label": FIELD_LABEL.get(a["field"], a["field"])})
    period = f"{MONTHS[month - 1]} {year}" if month else f"kalenderår {year}"
    return Report(
        title="Körjournal",
        period_label=period,
        year=year,
        month=month,
        registration=v["registration"] or "",
        vehicle=v["description"] or "",
        company=v["company"] or "",
        generated=datetime.now(j.tz).strftime("%Y-%m-%d %H:%M"),
        odometer_year_start=odo.get("year_start"),
        odometer_year_end=odo.get("year_end"),
        rows=rows,
        summary=summary,
        months=year_summary.get("months", []) if month is None else [],
        audit=audit,
        unclassified_count=sum(1 for t in closed if t["classification"] == "unclassified"),
        incomplete_count=sum(1 for t in closed if is_incomplete(t, optional)),
        open_trips=len(trips) - len(closed),
    )


def fmt_kr(v: float | None) -> str:
    return fmt_km(round(v), 0) if v else ""


def fmt_km(v: float | None, decimals: int = 1) -> str:
    if v is None:
        return ""
    s = f"{v:,.{decimals}f}".replace(",", " ").replace(".", ",")
    return s
