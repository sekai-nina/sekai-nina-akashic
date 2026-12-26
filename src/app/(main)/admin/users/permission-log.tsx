import { listPermissionChanges, type Permissions } from "@/lib/domain/permission-audit";
import { CLEARANCE_LABELS, formatDate, PERMISSION_ACTION_LABELS, USER_ROLE_LABELS } from "@/lib/utils";

const LIMIT = 50;

const show = (p: Permissions) => `${USER_ROLE_LABELS[p.role] ?? p.role}・${CLEARANCE_LABELS[p.clearance] ?? p.clearance}`;

/** 権限の変更の記録。管理者だけのページの中でだけ使う (呼び出し元の page.tsx が役割を確かめる) */
export async function PermissionLog() {
  const rows = await listPermissionChanges(LIMIT);
  if (rows.length === 0) return <p className="px-4 py-6 text-center text-sm text-slate-500">まだ記録がありません</p>;

  return (
    <ul className="divide-y divide-slate-100">
      {rows.map(({ id, createdAt, action, actorName, targetName, metadata: m }) => (
        <li key={id} className="px-4 py-3 text-sm">
          <p className="break-words text-slate-800">
            <span className="font-medium">{PERMISSION_ACTION_LABELS[action] ?? action}</span>
            {targetName && <span>: {targetName}</span>}
          </p>
          {(m.before || m.after) && (
            <p className="text-slate-600">
              {[m.before, m.after].filter((p) => p !== undefined).map(show).join(" → ")}
              {m.keyPermissions && `（${m.keyPermissions.join(", ")}）`}
            </p>
          )}
          <p className="mt-0.5 text-xs text-slate-500">
            {formatDate(createdAt, true)}　操作: {action === "api_key.create" ? "コマンド" : actorName ?? "名前の記録なし"}
            {m.invitedBy && `　招待した人: ${m.invitedBy}`}
          </p>
        </li>
      ))}
    </ul>
  );
}
