/** 企画の候補のまま (聖地にする前に) 公開した記事の、GitHub にあるファイル。偽の GitHub (`fake.mjs`) と見本データ (`seed.ts`) が同じ中身を使う */
export const PLACE_LOCATION = { lat: 35.61, lng: 139.71, name: "見本食堂", google_maps_url: "https://maps.google.com/?cid=1234567" };
export const PLACE_BODY = `見本のおでかけ。

- 見本食堂でごはんを食べた

\`\`\`cardlink
url: ${PLACE_LOCATION.google_maps_url}
title: "${PLACE_LOCATION.name}"
host: maps.google.com
lat: ${PLACE_LOCATION.lat}
lng: ${PLACE_LOCATION.lng}
\`\`\`
`;
export const PLACE_FILE = `---
title: 見本の記事 (場所つき)
short_id: bashomi
type: event
locations:
  - lat: ${PLACE_LOCATION.lat}
    lng: ${PLACE_LOCATION.lng}
    name: ${PLACE_LOCATION.name}
    google_maps_url: ${PLACE_LOCATION.google_maps_url}
---

${PLACE_BODY}`;
