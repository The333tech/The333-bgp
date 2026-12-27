#!/usr/bin/env python3
"""Inspect storage or retire only this installation's recorded update snapshots."""

import argparse
import json
import os
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.storage_retention import Docker, Retention, StorageError, operation_lock, storage_report
from app.maintenance import read_state


def size_text(value: int) -> str:
    amount = float(value)
    for unit in ("Б", "КиБ", "МиБ", "ГиБ", "ТиБ"):
        if amount < 1024 or unit == "ТиБ":
            return f"{amount:.1f} {unit}"
        amount /= 1024


def measurement_text(value: dict) -> str:
    if value.get("error"):
        return value["error"]
    if "free_bytes" in value:
        return f"свободно {size_text(value['free_bytes'])} из {size_text(value['total_bytes'])} (устройство {value['device']})"
    return size_text(value["bytes"]) + ("; каталог отсутствует" if not value.get("exists", True) else "")


def show_plan(plan: dict) -> None:
    print(f"Сохранить проверенных комплектов отката: {plan['keep']}")
    for name in plan["protected"]:
        print(f"  Оставить: {name}")
    for item in plan["files"]:
        print(f"  Удалить архив: {item['name']} ({size_text(item['bytes'])})")
    print(f"Объём архивов в списке удаления: {size_text(plan['archive_bytes'])}")
    for image in plan["images"]:
        print(f"  Удалить свободный образ: {', '.join(image['references'])} (логический размер {size_text(image['logical_bytes'])})")
    print(plan["image_space_note"])
    for message in [*plan["blockers"], *plan["skipped"]]:
        print(f"  Оставлено без изменений: {message}")
    if plan["unmanaged"]:
        print(f"Неучтённые/ручные файлы: {len(plan['unmanaged'])}; автоматически не удаляются.")
        archives = plan["unmanaged_archives"]
        print(f"  Из них архивов .tar.gz: {archives['count']}, логический размер {size_text(archives['logical_bytes'])}. "
              "Не включены в расчёт освобождения места.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("report", "cleanup", "record", "complete", "rolled-back"))
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--target-version")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--non-interactive", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--docker-sudo", action="store_true")
    args = parser.parse_args()
    if args.apply and args.dry_run:
        parser.error("--apply and --dry-run are mutually exclusive")
    project = Path(os.environ.get("THE333_PROJECT_DIR", "/opt/the333-bgp"))
    try:
        retention = Retention(project, Docker(["sudo", "-n", "docker"] if args.docker_sudo else None),
                              int(os.environ.get("UPDATE_BACKUP_RETENTION", "2")))
        if args.command == "report":
            report = storage_report(retention)
            if args.json:
                print(json.dumps(report, ensure_ascii=False))
            else:
                for label, key in (("Файлы проекта без архивов", "project_files"), ("Архивы обновлятора", "update_backups"),
                                   ("ZIP-бэкапы портала", "portal_backups"), ("Файловая система проекта", "project_filesystem"),
                                   ("Файловая система Docker", "docker_filesystem")):
                    print(f"{label}: {measurement_text(report[key])}")
                print(f"Docker Root Dir: {report['docker_root']}")
                for note in report["storage_notes"]:
                    print(f"Важно: {note}")
                for image in report["tracked_images"]:
                    print(f"Образ: {', '.join(image['references'])}; логический размер {size_text(image['logical_bytes'])}")
                show_plan(report["cleanup"])
            return 0
        if args.command in {"record", "complete", "rolled-back"}:
            if args.archive is None or (args.command == "record" and not args.target_version):
                parser.error("internal snapshot operation requires --archive and, for record, --target-version")
            with operation_lock(project, internal=True):
                operation = read_state(project / "runtime" / "operations")
                if args.command == "record":
                    retention.capture(args.archive, args.target_version, operation)
                elif args.command == "rolled-back":
                    retention.rolled_back(args.archive, operation)
                else:
                    retention.complete(args.archive, operation)
                    plan = retention.plan()
                    show_plan(plan)
                    if not plan["blockers"]:
                        print(json.dumps(retention.apply(plan), ensure_ascii=False))
            return 0
        plan = retention.plan()
        if not args.apply:
            print(json.dumps(plan, ensure_ascii=False)) if args.json else show_plan(plan)
            return 0
        if not args.non_interactive:
            if args.json or not sys.stdin.isatty():
                parser.error("interactive cleanup requires a terminal; use --apply --non-interactive explicitly")
            show_plan(plan)
            if input("Применить именно этот список? Введи YES: ") != "YES":
                print("Отменено. Файлы и образы не удалялись.")
                return 0
        with operation_lock(project):
            result = retention.apply(plan)
        if args.json:
            print(json.dumps(result, ensure_ascii=False))
        else:
            print(f"Удалено архивов: {len(result['removed_archives'])}; ссылок на образы: {len(result['removed_image_references'])}.")
            print(f"Файловая система проекта после очистки: {measurement_text(result['project_filesystem_after'])}")
            print(f"Docker Root Dir после очистки: {measurement_text(result['docker_filesystem_after'])}")
        return 0
    except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, StorageError) as exc:
        print(f"Обслуживание хранилища не выполнено: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
