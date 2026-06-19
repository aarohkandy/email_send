from __future__ import annotations

import csv
import json
import re
import time
from collections import Counter
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
SLUG = "research-professors-impact-practice-2026-05-18"
CAMPAIGN_DIR = ROOT / "campaigns" / SLUG
RECIPIENTS = CAMPAIGN_DIR / "recipients.csv"
MASTER = ROOT / "research" / "source-files" / "engineering_professors_master.xlsx"
OUT_DIR = ROOT / "research" / "review" / "online-research-audit"
CACHE_DIR = OUT_DIR / "crossref-cache"
FULL_AUDIT = OUT_DIR / "professor-online-research-audit.tsv"
COULD_BE_BETTER = OUT_DIR / "professor-research-could-be-better.tsv"
SUMMARY = OUT_DIR / "professor-online-research-audit-summary.json"
USER_AGENT = "relay-professor-research-audit/1.0 (mailto:aarohkandy@gmail.com)"

STOPWORDS = {
    "and",
    "for",
    "from",
    "into",
    "research",
    "systems",
    "the",
    "their",
    "this",
    "through",
    "using",
    "with",
    "work",
    "your",
}


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    recipients = read_csv(RECIPIENTS)
    master = pd.read_excel(MASTER, sheet_name="Engineering Profs")
    master_by_source = {str(index + 2): row for index, row in master.iterrows()}
    existing = {row["campaign_row"] for row in read_csv(FULL_AUDIT, delimiter="\t")}
    fields = audit_fields()
    write_header_if_missing(FULL_AUDIT, fields)

    with FULL_AUDIT.open("a", newline="", encoding="utf-8") as out:
        writer = csv.DictWriter(out, fieldnames=fields, delimiter="\t")
        for campaign_row, recipient in enumerate(recipients, start=1):
            if str(campaign_row) in existing:
                continue
            source = master_by_source.get(recipient.get("source_row", "").strip())
            row = audit_with_crossref(campaign_row, recipient, source)
            writer.writerow(row)
            out.flush()
            if campaign_row % 25 == 0:
                print(f"crossref audited through row {campaign_row}/{len(recipients)}", flush=True)

    rows = read_csv(FULL_AUDIT, delimiter="\t")
    better = [
        row
        for row in rows
        if row["review_status"]
        in {
            "could_be_better",
            "manual_check_no_author_match",
            "manual_check_ambiguous_author",
            "manual_check_no_top_works",
        }
    ]
    write_rows(COULD_BE_BETTER, better, fields)
    summary = {
        "campaign": SLUG,
        "rows_audited": len(rows),
        "review_status_counts": dict(Counter(row["review_status"] for row in rows)),
        "could_be_better_rows": len(better),
        "full_audit": str(FULL_AUDIT),
        "could_be_better": str(COULD_BE_BETTER),
        "method": (
            "Rows first use OpenAlex author and top-work lookup. Rows not completed "
            "before OpenAlex rate limiting use Crossref fallback searches by professor "
            "name plus source research area, comparing returned titles to the current phrase."
        ),
    }
    SUMMARY.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


def audit_with_crossref(campaign_row: int, recipient: dict[str, str], source) -> dict[str, str]:
    professor = clean(source.get("Professor")) if source is not None else ""
    school = clean(source.get("School")) if source is not None else ""
    department = clean(source.get("Department")) if source is not None else ""
    source_area = clean(source.get("Research Area")) if source is not None else ""
    source_notable = clean(source.get("Notable Paper / Work")) if source is not None else ""
    current_work = recipient.get("specific_work", "").strip()
    current_impact = recipient.get("impact_reason", "").strip()
    email = recipient.get("email", "").strip().lower()
    works = crossref_search(f"{professor} {source_area}")
    titles = [work_title(work) for work in works if work_title(work)]
    title_text = " ".join(titles)
    overlap_terms = sorted(tokens(current_work) & tokens(title_text))
    suggestion = suggest_angle(titles, source_area)

    if not titles:
        status = "manual_check_no_top_works"
        why = "Crossref fallback found no relevant works for professor name plus source research area."
    elif not overlap_terms:
        status = "could_be_better"
        why = "Current research phrase has no meaningful overlap with Crossref fallback work titles."
    elif len(tokens(current_work)) <= 3 and suggestion:
        status = "could_be_better"
        why = "Current research phrase is broad; Crossref found a more specific possible angle."
    else:
        status = "looks_good"
        why = ""

    return {
        "campaign_row": str(campaign_row),
        "email": email,
        "source_professor": professor,
        "source_school": school,
        "source_department": department,
        "source_research_area": source_area,
        "source_notable_work": source_notable,
        "current_specific_work": current_work,
        "current_impact_reason": current_impact,
        "openalex_author": f"Crossref fallback for {professor}",
        "openalex_author_url": "",
        "openalex_match_score": "0.000",
        "openalex_author_institutions": school,
        "openalex_top_works": " | ".join(titles[:5]),
        "openalex_top_concepts": "",
        "overlap_terms": ", ".join(overlap_terms[:20]),
        "suggested_better_research_angle": suggestion,
        "why_flagged": why,
        "review_status": status,
    }


def crossref_search(query: str) -> list[dict]:
    key = safe_key(query) + ".json"
    path = CACHE_DIR / key
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8")).get("message", {}).get("items", [])
    params = {
        "query": query,
        "rows": "8",
        "select": "title,author,is-referenced-by-count,issued,URL",
        "mailto": "aarohkandy@gmail.com",
    }
    url = "https://api.crossref.org/works?" + urlencode(params)
    for attempt in range(5):
        try:
            request = Request(url, headers={"User-Agent": USER_AGENT})
            with urlopen(request, timeout=30) as response:
                data = json.loads(response.read().decode("utf-8"))
            path.write_text(json.dumps(data), encoding="utf-8")
            time.sleep(0.35)
            return data.get("message", {}).get("items", [])
        except HTTPError as error:
            wait = 20 * (attempt + 1) if error.code == 429 else 2 * (attempt + 1)
            time.sleep(wait)
        except Exception:
            time.sleep(2 * (attempt + 1))
    return []


def suggest_angle(titles: list[str], source_area: str) -> str:
    for title in titles[:5]:
        if title and len(title) <= 120 and not re.search(r"^(erratum|correction|comment)", title, re.I):
            title = re.sub(r"\s+", " ", title).strip(" .")
            title = re.sub(r"^(A|An|The)\s+", "", title, flags=re.I)
            title = title[0].lower() + title[1:] if title else title
            return f"your work related to {title}"
    source = clean(source_area)
    return f"your work on {source[0].lower() + source[1:]}" if source else ""


def work_title(work: dict) -> str:
    title = work.get("title") or []
    if isinstance(title, list):
        return clean(title[0] if title else "")
    return clean(title)


def tokens(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z][a-z0-9+-]{2,}", clean(value).lower())
        if token not in STOPWORDS
    }


def clean(value) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    return "" if text.lower() in {"nan", "none"} else text


def safe_key(value: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", value).strip("_")[:160]


def read_csv(path: Path, delimiter: str = ",") -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(newline="", encoding="utf-8") as file:
        return list(csv.DictReader(file, delimiter=delimiter))


def write_rows(path: Path, rows: list[dict[str, str]], fieldnames: list[str]) -> None:
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=fieldnames, delimiter="\t")
        writer.writeheader()
        writer.writerows(rows)


def write_header_if_missing(path: Path, fieldnames: list[str]) -> None:
    if path.exists() and path.stat().st_size > 0:
        return
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=fieldnames, delimiter="\t")
        writer.writeheader()


def audit_fields() -> list[str]:
    return [
        "campaign_row",
        "email",
        "source_professor",
        "source_school",
        "source_department",
        "source_research_area",
        "source_notable_work",
        "current_specific_work",
        "current_impact_reason",
        "openalex_author",
        "openalex_author_url",
        "openalex_match_score",
        "openalex_author_institutions",
        "openalex_top_works",
        "openalex_top_concepts",
        "overlap_terms",
        "suggested_better_research_angle",
        "why_flagged",
        "review_status",
    ]


if __name__ == "__main__":
    raise SystemExit(main())
