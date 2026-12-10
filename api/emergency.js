// api/emergency.js - 공공데이터포털 응급실 실시간 현황 + 좌표 + 진료불가 메시지 통합 API
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const rawKey = process.env.DATA_GO_KR_KEY;

  if (!rawKey) {
    return res.status(500).json({ error: 'Vercel 환경변수(DATA_GO_KR_KEY)가 설정되지 않았습니다.' });
  }

  // Encoding 키든 Decoding 키든 자동 처리
  const serviceKey = rawKey.includes('%') ? rawKey : encodeURIComponent(rawKey);
  const stage1 = encodeURIComponent(req.query.stage1 || '경기도');

  // XML <item> 태그를 JSON 배열로 변환하는 경량 파서
  const parseItems = (xml) => {
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let match;
    while ((match = itemRegex.exec(xml)) !== null) {
      const obj = {};
      const tagRegex = /<([a-zA-Z0-9_]+)>([\s\S]*?)<\/\1>/g;
      let t;
      while ((t = tagRegex.exec(match[1])) !== null) {
        obj[t[1]] = t[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
      }
      items.push(obj);
    }
    return items;
  };

  try {
    const base = 'http://apis.data.go.kr/B552657/ErmctInfoInqireService';
    // 1. 실시간 가용병상, 2. 응급의료기관 목록(좌표), 3. 실시간 진료불가 메시지 동시 호출
    const [bedRes, listRes, msgRes] = await Promise.all([
      fetch(`${base}/getEmrrmRltmUsefulSckbdInfoInqire?serviceKey=${serviceKey}&STAGE1=${stage1}&pageNo=1&numOfRows=100`),
      fetch(`${base}/getEgytListInfoInqire?serviceKey=${serviceKey}&Q0=${stage1}&pageNo=1&numOfRows=100`),
      fetch(`${base}/getEmrrmSrsillDissMsgInqire?serviceKey=${serviceKey}&Q0=${stage1}&pageNo=1&numOfRows=200`)
    ]);

    const [bedXml, listXml, msgXml] = await Promise.all([bedRes.text(), listRes.text(), msgRes.text()]);

    const beds = parseItems(bedXml);
    const lists = parseItems(listXml);
    const msgs = parseItems(msgXml);

    // 기관ID(hpid) 기준으로 좌표 및 진료불가 메시지 병합
    const listMap = Object.fromEntries(lists.map(i => [i.hpid, i]));
    const msgMap = {};
    msgs.forEach(m => {
      if (!m.hpid || !m.symBlkMsg) return;
      if (!msgMap[m.hpid]) msgMap[m.hpid] = [];
      msgMap[m.hpid].push(m.symBlkMsg);
    });

    const merged = beds
      .map(b => {
        const info = listMap[b.hpid] || {};
        const warnings = msgMap[b.hpid] || [];
        return {
          id: b.hpid,
          name: b.dutyName || info.dutyName,
          type: '응급실',
          lat: parseFloat(info.wgs84Lat || 0),
          lng: parseFloat(info.wgs84Lon || 0),
          phone: b.dutyTel3 || info.dutyTel3 || info.dutyTel1 || '',
          address: info.dutyAddr || '',
          erBeds: parseInt(b.hvec || '0', 10),     // 일반 응급실 잔여 병상
          pedBeds: parseInt(b.hv28 || '0', 10),    // 소아 응급실 잔여 병상
          warnings: warnings,                       // 실시간 진료불가/전문의 부재 공지
          hasWarning: warnings.length > 0,
          updatedAt: b.hvidate || ''
        };
      })
      .filter(h => h.lat && h.lng);

    res.status(200).json({ count: merged.length, items: merged });
  } catch (err) {
    res.status(500).json({ error: '공공데이터 API 호출 실패', detail: err.message });
  }
}
