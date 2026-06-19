from __future__ import annotations

import csv
import json
import re
import sys
import time
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
from urllib.parse import urlencode
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
SLUG = "research-professors-impact-practice-2026-05-18"
CAMPAIGN_DIR = ROOT / "campaigns" / SLUG
RECIPIENTS = CAMPAIGN_DIR / "recipients.csv"
MASTER = ROOT / "research" / "source-files" / "engineering_professors_master.xlsx"
OUT_DIR = ROOT / "research" / "review" / "online-research-audit"
CACHE_DIR = OUT_DIR / "openalex-cache"
FULL_AUDIT = OUT_DIR / "professor-online-research-audit.tsv"
COULD_BE_BETTER = OUT_DIR / "professor-research-could-be-better.tsv"
SUMMARY = OUT_DIR / "professor-online-research-audit-summary.json"

OPENALEX = "https://api.openalex.org"
MAILTO = "aarohkandy@gmail.com"
USER_AGENT = "relay-professor-research-audit/1.0 (mailto:aarohkandy@gmail.com)"

STOPWORDS = {
    "and",
    "for",
    "from",
    "into",
    "lab",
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

    existing = read_existing(FULL_AUDIT)
    fieldnames = audit_fields()
    write_header_if_missing(FULL_AUDIT, fieldnames)

    with FULL_AUDIT.open("a", newline="", encoding="utf-8") as out:
        writer = csv.DictWriter(out, fieldnames=fieldnames, delimiter="\t")
        for campaign_row, recipient in enumerate(recipients, start=1):
            key = str(campaign_row)
            if key in existing:
                continue

            source = master_by_source.get(recipient.get("source_row", "").strip())
            audit_row = audit_recipient(campaign_row, recipient, source)
            writer.writerow(audit_row)
            out.flush()

            if campaign_row % 25 == 0:
                print(f"audited {campaign_row}/{len(recipients)}", flush=True)

    rows = read_csv(FULL_AUDIT, delimiter="\t")
    better_rows = [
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
    write_rows(COULD_BE_BETTER, better_rows, fieldnames)

    summary = {
        "campaign": SLUG,
        "rows_audited": len(rows),
        "review_status_counts": dict(Counter(row["review_status"] for row in rows)),
        "could_be_better_rows": len(better_rows),
        "full_audit": str(FULL_AUDIT),
        "could_be_better": str(COULD_BE_BETTER),
        "method": (
            "For each campaign row, search OpenAlex authors by professor name, "
            "score the author match against the source name/school/research area, "
            "fetch top cited works for the best author, and compare current "
            "specific_work tokens against top work titles and OpenAlex concepts."
        ),
    }
    SUMMARY.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


def audit_recipient(campaign_row: int, recipient: dict[str, str], source) -> dict[str, str]:
    professor = clean(source.get("Professor")) if source is not None else ""
    school = clean(source.get("School")) if source is not None else ""
    department = clean(source.get("Department")) if source is not None else ""
    source_area = clean(source.get("Research Area")) if source is not None else ""
    source_notable = clean(source.get("Notable Paper / Work")) if source is not None else ""
    email = recipient.get("email", "").strip().lower()
    current_work = recipient.get("specific_work", "").strip()
    current_impact = recipient.get("impact_reason", "").strip()

    author_candidates = search_authors(professor)
    scored = [score_author(candidate, professor, school, source_area, current_work) for candidate in author_candidates]
    scored.sort(key=lambda item: item["score"], reverse=True)
    best = scored[0] if scored else None

    works: list[dict] = []
    if best and best["score"] >= 0.42:
        works = get_top_works(best["author"].get("id", ""))

    comparison = compare_current_to_online(current_work, source_area, source_notable, works)
    review_status = decide_status(best, scored, works, comparison)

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
        "openalex_author": best["author"].get("display_name", "") if best else "",
        "openalex_author_url": best["author"].get("id", "") if best else "",
        "openalex_match_score": f"{best['score']:.3f}" if best else "0.000",
        "openalex_author_institutions": "; ".join(best["institutions"]) if best else "",
        "openalex_top_works": " | ".join(work_title(work) for work in works[:5]),
        "openalex_top_concepts": "; ".join(comparison["top_concepts"]),
        "overlap_terms": ", ".join(comparison["overlap_terms"]),
        "suggested_better_research_angle": comparison["suggestion"],
        "why_flagged": comparison["why_flagged"],
        "review_status": review_status,
    }


def search_authors(name: str) -> list[dict]:
    if not name:
        return []
    key = safe_key(f"authors-{name}") + ".json"
    data = cached_get(
        CACHE_DIR / key,
        f"{OPENALEX}/authors",
        {"search": name, "per-page": "8", "mailto": MAILTO},
    )
    return data.get("results", [])


def get_top_works(author_id: str) -> list[dict]:
    if not author_id:
        return []
    key = safe_key(f"works-{author_id}") + ".json"
    data = cached_get(
        CACHE_DIR / key,
        f"{OPENALEX}/works",
        {
            "filter": f"authorships.author.id:{author_id.rsplit('/', 1)[-1]}",
            "sort": "cited_by_count:desc",
            "per-page": "8",
            "mailto": MAILTO,
        },
    )
    return data.get("results", [])


def cached_get(path: Path, url: str, params: dict[str, str]) -> dict:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))

    full_url = f"{url}?{urlencode(params)}"
    last_error = None
    for attempt in range(5):
        try:
            request = Request(full_url, headers={"User-Agent": USER_AGENT})
            with urlopen(request, timeout=30) as response:
                data = json.loads(response.read().decode("utf-8"))
            path.write_text(json.dumps(data), encoding="utf-8")
            time.sleep(0.25)
            return data
        except HTTPError as error:
            last_error = error
            if error.code == 429:
                retry_after = error.headers.get("Retry-After")
                wait = int(retry_after) if retry_after and retry_after.isdigit() else 30 * (attempt + 1)
                print(f"OpenAlex rate limited; waiting {wait}s", flush=True)
                time.sleep(wait)
                continue
            time.sleep(2.0 * (attempt + 1))
        except Exception as error:
            last_error = error
            time.sleep(2.0 * (attempt + 1))
    raise RuntimeError(f"OpenAlex request failed after retries: {full_url}: {last_error}")


def score_author(author: dict, professor: str, school: str, source_area: str, current_work: str) -> dict:
    display = clean(author.get("display_name"))
    name_score = SequenceMatcher(None, normalize_name(display), normalize_name(professor)).ratio()
    institutions = author_institutions(author)
    institution_blob = " ".join(institutions).lower()
    school_tokens = tokens(school)
    institution_score = 0.0
    if school_tokens:
        hits = sum(1 for token in school_tokens if token in institution_blob)
        institution_score = hits / max(len(school_tokens), 1)

    concept_blob = " ".join(concept.get("display_name", "") for concept in author.get("x_concepts", [])[:12])
    research_tokens = tokens(f"{source_area} {current_work}")
    concept_tokens = tokens(concept_blob)
    concept_score = overlap_ratio(research_tokens, concept_tokens)
    score = (0.58 * name_score) + (0.25 * institution_score) + (0.17 * concept_score)
    return {
        "author": author,
        "score": score,
        "institutions": institutions,
    }


def compare_current_to_online(current_work: str, source_area: str, source_notable: str, works: list[dict]) -> dict:
    current_terms = tokens(current_work)
    source_terms = tokens(f"{source_area} {source_notable}")
    work_text = " ".join(work_title(work) for work in works[:8])
    concept_names: list[str] = []
    for work in works[:8]:
        for concept in work.get("concepts", [])[:5]:
            name = clean(concept.get("display_name"))
            if name:
                concept_names.append(name)

    online_terms = tokens(f"{work_text} {' '.join(concept_names)}")
    overlap_terms = sorted(current_terms & online_terms)
    source_overlap_terms = sorted(source_terms & online_terms)
    top_concepts = dedupe(concept_names)[:12]
    suggestion = suggest_angle(works, top_concepts, source_area, current_work)

    why = ""
    if not works:
        why = "No top works were found for the matched author."
    elif len(overlap_terms) == 0:
        why = "Current research phrase has no meaningful overlap with the author's top cited OpenAlex works/concepts."
    elif len(current_terms) <= 3 and suggestion:
        why = "Current research phrase is very broad; a more specific top-work angle may read better."
    elif suggestion and source_overlap_terms and not set(overlap_terms) & set(source_overlap_terms[:6]):
        why = "Source research area overlaps online work, but the current phrase may not use the strongest terms."

    return {
        "overlap_terms": overlap_terms[:20],
        "source_overlap_terms": source_overlap_terms[:20],
        "top_concepts": top_concepts,
        "suggestion": suggestion,
        "why_flagged": why,
    }


def decide_status(best, scored: list[dict], works: list[dict], comparison: dict[str, object]) -> str:
    if not best:
        return "manual_check_no_author_match"
    if best["score"] < 0.42:
        return "manual_check_no_author_match"
    if len(scored) > 1 and scored[0]["score"] - scored[1]["score"] < 0.05:
        return "manual_check_ambiguous_author"
    if not works:
        return "manual_check_no_top_works"
    if comparison["why_flagged"]:
        return "could_be_better"
    return "looks_good"


def suggest_angle(works: list[dict], concepts: list[str], source_area: str, current_work: str) -> str:
    for work in works[:5]:
        title = work_title(work)
        if title and len(title) <= 120 and not title_is_noise(title):
            title_terms = tokens(title)
            if title_terms and overlap_ratio(title_terms, tokens(current_work)) < 0.9:
                return phrase_from_title(title)

    source = clean(source_area)
    if source:
        return f"your work on {source[0].lower() + source[1:]}"
    if concepts:
        return f"your work on {', '.join(concepts[:3]).lower()}"
    return ""


def phrase_from_title(title: str) -> str:
    title = re.sub(r"\s+", " ", title).strip(" .")
    title = re.sub(r"^(A|An|The)\s+", "", title, flags=re.I)
    title = title[0].lower() + title[1:] if title else title
    return f"your work related to {title}"


def work_title(work: dict) -> str:
    return clean(work.get("display_name") or work.get("title"))


def title_is_noise(title: str) -> bool:
    return bool(re.search(r"^(erratum|correction|comment on|reply to)", title, re.I))


def author_institutions(author: dict) -> list[str]:
    names: list[str] = []
    last = author.get("last_known_institution") or {}
    if last.get("display_name"):
        names.append(last["display_name"])
    for affiliation in author.get("affiliations", [])[:5]:
        institution = affiliation.get("institution") or {}
        if institution.get("display_name"):
            names.append(institution["display_name"])
    return dedupe(names)


def tokens(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z][a-z0-9+-]{2,}", clean(value).lower())
        if token not in STOPWORDS
    }


def overlap_ratio(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    return len(left & right) / max(len(left), 1)


def normalize_name(value: str) -> str:
    return re.sub(r"[^a-z]", "", clean(value).lower())


def safe_key(value: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", value).strip("_")[:160]


def clean(value) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    return "" if text.lower() in {"nan", "none"} else text


def dedupe(values: list[str]) -> list[str]:
    seen = set()
    output = []
    for value in values:
        key = value.strip().lower()
        if key and key not in seen:
            seen.add(key)
            output.append(value.strip())
    return output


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


def read_existing(path: Path) -> set[str]:
    rows = read_csv(path, delimiter="\t")
    return {row["campaign_row"] for row in rows if row.get("campaign_row")}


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
