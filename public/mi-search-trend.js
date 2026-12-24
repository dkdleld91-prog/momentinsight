// 검색어 트렌드 화면(대표 지시 2026-11-09). 네이버 데이터랩 검색어트렌드와 같은 조건으로 주제어를 겹쳐 비교한다.
// 다른 화면의 상태는 읽거나 바꾸지 않는다. 화면 글자는 전부 textContent 로만 넣는다.
(function () {
  "use strict";
  var MIN_DATE = "2016-01-01";
  var MAX_TOPICS = 5;
  var DAY = 86400000;
  var KST = 9 * 3600000;
  var API_PATH = "/api/client/keyword-research?mode=search-trend";
  var UNIT_LABEL = { date: "일간", week: "주간", month: "월간" };
  var DEVICE_LABEL = { "": "전체", mo: "모바일", pc: "PC" };
  var GENDER_LABEL = { "": "전체", f: "여성", m: "남성" };
  var AGE_OPTIONS = [["1", "~12"], ["2", "13~18"], ["3", "19~24"], ["4", "25~29"], ["5", "30~34"], ["6", "35~39"], ["7", "40~44"], ["8", "45~49"], ["9", "50~54"], ["10", "55~59"], ["11", "60~"]];
  var PERIODS = [["1m", "최근 1개월"], ["3m", "최근 3개월"], ["1y", "최근 1년"], ["all", "전체"], ["custom", "직접 입력"]];
  var SVG_NS = "http://www.w3.org/2000/svg";

  function text(value) { return String(value === null || value === undefined ? "" : value).replace(/\s+/g, " ").trim(); }
  function ms(date) { return Date.parse(date + "T00:00:00Z"); }
  function isoDate(time) { return new Date(time).toISOString().slice(0, 10); }
  function dotted(date) { return String(date).replace(/-/g, "."); }
  function series(slot) { return "var(--mi-chart-" + (slot + 1) + ")"; }
  function latestDate(nowMs) { return isoDate(nowMs + KST - DAY); }
  function presetStart(period, end) {
    if (period === "all") return MIN_DATE;
    var date = new Date(ms(end));
    var months = period === "1m" ? 1 : period === "3m" ? 3 : period === "1y" ? 12 : 0;
    if (!months) return "";
    var day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - months);
    var last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
    var start = isoDate(date.getTime());
    return start < MIN_DATE ? MIN_DATE : start;
  }
  function splitKeywords(value) {
    var seen = Object.create(null);
    return String(value === null || value === undefined ? "" : value).split(",").map(text).filter(function (keyword) {
      var id = keyword.toLowerCase();
      if (!keyword || seen[id]) return false;
      seen[id] = true;
      return true;
    });
  }

  function defaultUnit(period, startDate, endDate) {
    if (period === "1m" || period === "3m") return "date";
    if (period === "all") return "month";
    if (period !== "custom") return "week";
    var days = (ms(endDate) - ms(startDate)) / DAY + 1;
    if (!(days > 0)) return "week";
    return days <= 100 ? "date" : days <= 800 ? "week" : "month";
  }

  function monthIndex(time) {
    var date = new Date(time);
    return date.getUTCFullYear() * 12 + date.getUTCMonth();
  }
  function monthStart(index) { return Date.UTC(Math.floor(index / 12), index % 12, 1); }
  function lastFullMonth(endTime) { return monthIndex(endTime + DAY) - 1; }
  function validRatio(value) {
    return (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && isFinite(value);
  }
  function eachValue(points, visit) {
    points.forEach(function (point) {
      var time = typeof point.time === "number" ? point.time : ms(point.period);
      var value = point.value === undefined ? point.ratio : point.value;
      if (isFinite(time) && validRatio(value)) visit(time, Number(value));
    });
  }

  // 실제 달력 칸으로 비교한다. 중간이나 끝이 빠져도 더 오래된 값으로 당겨 채우지 않는다.
  function changePercent(points, unit, endDate) {
    var end = ms(endDate);
    var monthly = unit === "month";
    var weekly = unit === "week";
    var size = monthly ? 1 : weekly ? 4 : 28;
    var step = monthly ? 1 : weekly ? 7 * DAY : DAY;
    var last = monthly ? lastFullMonth(end) : weekly ? -Infinity : end;
    var values = Object.create(null);
    eachValue(points, function (time, value) {
      if (time > end) return;
      if (weekly && time + 6 * DAY <= end) last = Math.max(last, time);
      // 소수 다섯 자리까지 정수로 합산해 0.5 반올림과 300% 경계를 보존한다.
      values[monthly ? monthIndex(time) : time] = Math.round(value * 100000);
    });
    if (weekly && end - last >= 13 * DAY) return null;
    var current = 0;
    var previous = 0;
    for (var i = 0; i < size * 2; i += 1) {
      var value = values[last - i * step];
      if (value === undefined) return null;
      if (i < size) current += value;
      else previous += value;
    }
    return previous ? (current - previous) * 100 / previous : null;
  }
  function roundChange(percent) {
    if (percent === null) return null;
    var magnitude = Math.round(Math.abs(percent));
    return percent < 0 && magnitude ? -magnitude : magnitude;
  }
  // 정수 변화율(%) 또는 null. 화면의 300% 초과 여부는 반올림 전에 판정한다.
  function recentChange(points, unit, endDate) {
    return roundChange(changePercent(points, unit, endDate));
  }

  // 월별로 먼저 평균을 낸 뒤 같은 달끼리 합친다. 완전한 달이 있으면 양끝의 부분 월은 제외한다.
  function monthShape(points, conditions) {
    var start = ms(conditions.startDate);
    var end = ms(conditions.endDate);
    var firstMonth = monthIndex(start);
    var byMonth = Object.create(null);
    var months = [];
    var i;
    for (i = 0; i < 12; i += 1) months.push({ full: [], partial: [] });
    eachValue(points, function (time, value) {
      if (conditions.timeUnit === "week" && time < start) {
        if (time + 6 * DAY < start) return;
        time = start;
      }
      var key = monthIndex(time);
      if (key < firstMonth || time > end || (time < start && conditions.timeUnit === "date")) return;
      var bucket = byMonth[key] || (byMonth[key] = { sum: 0, count: 0 });
      bucket.sum += value;
      bucket.count += 1;
    });
    Object.keys(byMonth).forEach(function (key) {
      var index = Number(key);
      var full = monthStart(index) >= start && monthStart(index + 1) <= end + DAY;
      var bucket = byMonth[key];
      months[index % 12][full ? "full" : "partial"].push(bucket.sum / bucket.count);
    });
    var peak = 0;
    var averages = months.map(function (month) {
      var list = month.full.length ? month.full : month.partial;
      if (!list.length) return null;
      var avg = list.reduce(function (sum, v) { return sum + v; }, 0) / list.length;
      peak = Math.max(peak, avg);
      return avg;
    });
    return averages.map(function (avg) { return avg === null ? null : peak ? Math.round(avg / peak * 100) : 0; });
  }

  // 응답 → 그래프·표·엑셀이 함께 쓰는 값. 네이버가 보내지 않은 구간은 null 로 남긴다.
  function buildModel(payload, slots) {
    var known = Object.create(null);
    var list = (payload && Array.isArray(payload.results) ? payload.results : []).map(function (result, index) {
      var points = [];
      (Array.isArray(result.data) ? result.data : []).forEach(function (point) {
        if (!point || !validRatio(point.ratio)) return;
        known[point.period] = true;
        points.push({ period: point.period, time: ms(point.period), value: Number(point.ratio) });
      });
      var total = 0;
      var peak = null;
      points.forEach(function (point) {
        total += point.value;
        if (!peak || point.value > peak.value) peak = point;
      });
      var byPeriod = Object.create(null);
      points.forEach(function (point) { byPeriod[point.period] = point.value; });
      return {
        slot: slots && slots[index] !== undefined ? slots[index] : index,
        title: text(result.title),
        keywords: Array.isArray(result.keywords) ? result.keywords.map(text) : [],
        points: points,
        byPeriod: byPeriod,
        average: points.length ? total / points.length : null,
        peak: peak
      };
    });
    var periods = Object.keys(known).sort();
    return { series: list, periods: periods, times: periods.map(ms), conditions: payload && payload.conditions ? payload.conditions : {} };
  }

  // 네이버가 건너뛴 구간은 선을 끊는다. 집계 단위보다 간격이 크면 빠진 것으로 본다.
  function segmentsOf(points, unit) {
    var limit = unit === "date" ? 1.5 * DAY : unit === "week" ? 8 * DAY : 32 * DAY;
    var segments = [];
    var current = [];
    points.forEach(function (point) {
      if (current.length && point.time - current[current.length - 1].time > limit) {
        segments.push(current);
        current = [];
      }
      current.push(point);
    });
    if (current.length) segments.push(current);
    return segments;
  }

  // 화면 폭보다 점이 많으면 모양과 최고점을 지키며 그리는 점만 줄인다(값은 툴팁·표에 그대로 남는다).
  function thinIndices(values, target, keepIndex) {
    var count = values.length;
    var all = [];
    var index;
    if (count <= target || target < 3) {
      for (index = 0; index < count; index += 1) all.push(index);
      return all;
    }
    var picked = [0];
    var bucket = (count - 2) / (target - 2);
    var anchor = 0;
    for (var i = 0; i < target - 2; i += 1) {
      var from = Math.floor(i * bucket) + 1;
      var to = Math.min(Math.floor((i + 1) * bucket) + 1, count - 1);
      var avgFrom = to;
      var avgTo = Math.min(Math.floor((i + 2) * bucket) + 1, count);
      var size = Math.max(1, avgTo - avgFrom);
      var sumX = 0;
      var sumY = 0;
      for (var j = avgFrom; j < avgTo; j += 1) { sumX += j; sumY += values[j]; }
      sumX /= size;
      sumY /= size;
      var best = from;
      var bestArea = -1;
      for (var k = from; k < to; k += 1) {
        var area = Math.abs((anchor - sumX) * (values[k] - values[anchor]) - (anchor - k) * (sumY - values[anchor]));
        if (area > bestArea) { bestArea = area; best = k; }
      }
      picked.push(best);
      anchor = best;
    }
    picked.push(count - 1);
    if (keepIndex >= 0 && keepIndex < count && picked.indexOf(keepIndex) < 0) picked.push(keepIndex);
    return picked.sort(function (a, b) { return a - b; });
  }

  function linePath(points) {
    return "M" + points.map(function (point) { return point[0].toFixed(1) + "," + point[1].toFixed(1); }).join("L");
  }

  // 주간·월간처럼 점이 적을 때는 지점을 지나면서 넘치지 않는 곡선으로 그린다.
  function curvePath(points) {
    var n = points.length;
    if (n < 3) return linePath(points);
    var dx = [];
    var slope = [];
    var tangent = [];
    var i;
    for (i = 0; i < n - 1; i += 1) {
      dx[i] = points[i + 1][0] - points[i][0];
      slope[i] = (points[i + 1][1] - points[i][1]) / dx[i];
    }
    tangent[0] = slope[0];
    tangent[n - 1] = slope[n - 2];
    for (i = 1; i < n - 1; i += 1) {
      tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : 3 * (dx[i - 1] + dx[i]) / ((2 * dx[i] + dx[i - 1]) / slope[i - 1] + (dx[i] + 2 * dx[i - 1]) / slope[i]);
    }
    var path = "M" + points[0][0].toFixed(1) + "," + points[0][1].toFixed(1);
    for (i = 0; i < n - 1; i += 1) {
      var h = dx[i] / 3;
      path += "C" + (points[i][0] + h).toFixed(1) + "," + (points[i][1] + tangent[i] * h).toFixed(1) + " " + (points[i + 1][0] - h).toFixed(1) + "," + (points[i + 1][1] - tangent[i + 1] * h).toFixed(1) + " " + points[i + 1][0].toFixed(1) + "," + points[i + 1][1].toFixed(1);
    }
    return path;
  }

  function xTicks(periods) {
    var out = [];
    if (!periods.length) return out;
    var span = (ms(periods[periods.length - 1]) - ms(periods[0])) / DAY;
    var step = Math.max(1, Math.round(periods.length / 6));
    periods.forEach(function (period, index) {
      var parts = period.split("-");
      var previous = index ? periods[index - 1].split("-") : null;
      var month = Number(parts[1]);
      if (span > 900) {
        if (previous && previous[0] !== parts[0]) out.push({ index: index, label: parts[0] + "년", major: true });
      } else if (span > 240) {
        if (previous && previous[1] !== parts[1] && (month - 1) % 2 === 0) out.push({ index: index, label: month === 1 ? parts[0] + "년 1월" : month + "월", major: month === 1 });
      } else if (span > 45) {
        if (previous && previous[1] !== parts[1]) out.push({ index: index, label: month === 1 ? parts[0] + "년 1월" : month + "월", major: false });
      } else if (index % step === 0) {
        out.push({ index: index, label: month + "." + Number(parts[2]), major: false });
      }
    });
    return out;
  }

  function nearestIndex(times, time) {
    var low = 0;
    var high = times.length - 1;
    while (high - low > 1) {
      var middle = Math.floor((low + high) / 2);
      if (times[middle] <= time) low = middle; else high = middle;
    }
    return Math.abs(times[low] - time) <= Math.abs(times[high] - time) ? low : high;
  }

  function conditionTexts(conditions) {
    var ages = Array.isArray(conditions.ages) ? conditions.ages : [];
    var ageNames = AGE_OPTIONS.filter(function (age) { return ages.indexOf(age[0]) >= 0; }).map(function (age) { return age[1]; });
    return [
      dotted(conditions.startDate) + " ~ " + dotted(conditions.endDate),
      UNIT_LABEL[conditions.timeUnit] || "",
      "범위 " + (DEVICE_LABEL[conditions.device || ""] || "전체"),
      "성별 " + (GENDER_LABEL[conditions.gender || ""] || "전체"),
      "연령 " + (ageNames.length ? ageNames.join(", ") : "전체")
    ];
  }

  // ── 엑셀 파일(외부 라이브러리 없음) ──
  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n += 1) {
      var c = n;
      for (var bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  }());
  function crc32(bytes) {
    var crc = 0xffffffff;
    for (var index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 255] ^ crc >>> 8;
    return (crc ^ 0xffffffff) >>> 0;
  }
  function xmlText(value) {
    return String(value).replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function columnName(index) {
    var name = "";
    for (var n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  }
  function zipStore(files) {
    var encoder = new TextEncoder();
    var entries = files.map(function (file) {
      var name = encoder.encode(file[0]);
      var content = encoder.encode(file[1]);
      return { name: name, content: content, crc: crc32(content), offset: 0 };
    });
    var localSize = entries.reduce(function (sum, entry) { return sum + 30 + entry.name.length + entry.content.length; }, 0);
    var centralSize = entries.reduce(function (sum, entry) { return sum + 46 + entry.name.length; }, 0);
    var out = new Uint8Array(localSize + centralSize + 22);
    var view = new DataView(out.buffer);
    var offset = 0;
    entries.forEach(function (entry) {
      entry.offset = offset;
      view.setUint32(offset, 0x04034b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 0x0800, true);
      view.setUint16(offset + 10, 0, true); view.setUint16(offset + 12, 0x0021, true);
      view.setUint32(offset + 14, entry.crc, true); view.setUint32(offset + 18, entry.content.length, true); view.setUint32(offset + 22, entry.content.length, true);
      view.setUint16(offset + 26, entry.name.length, true);
      out.set(entry.name, offset + 30);
      out.set(entry.content, offset + 30 + entry.name.length);
      offset += 30 + entry.name.length + entry.content.length;
    });
    entries.forEach(function (entry) {
      view.setUint32(offset, 0x02014b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 20, true); view.setUint16(offset + 8, 0x0800, true);
      view.setUint16(offset + 12, 0, true); view.setUint16(offset + 14, 0x0021, true);
      view.setUint32(offset + 16, entry.crc, true); view.setUint32(offset + 20, entry.content.length, true); view.setUint32(offset + 24, entry.content.length, true);
      view.setUint16(offset + 28, entry.name.length, true); view.setUint32(offset + 42, entry.offset, true);
      out.set(entry.name, offset + 46);
      offset += 46 + entry.name.length;
    });
    view.setUint32(offset, 0x06054b50, true); view.setUint16(offset + 8, entries.length, true); view.setUint16(offset + 10, entries.length, true);
    view.setUint32(offset + 12, centralSize, true); view.setUint32(offset + 16, localSize, true);
    return out;
  }
  // 조회 조건을 위에 함께 적는다. 100의 기준이 조건마다 달라서 조건 없는 숫자는 뜻이 없다.
  function workbookRows(model) {
    var rows = [[{ text: "검색어 트렌드", bold: true }], [{ text: "조건: " + conditionTexts(model.conditions).join(", ") }], [{ text: "값은 이번 조회에서 가장 높은 지점을 100으로 놓은 상대 수치입니다. 출처: 네이버 데이터랩." }]];
    model.series.forEach(function (item) { rows.push([{ text: "주제어: " + item.title }, { text: "검색어: " + item.keywords.join(", ") }]); });
    rows.push([]);
    rows.push([{ text: "날짜", bold: true }].concat(model.series.map(function (item) { return { text: item.title, bold: true }; })));
    model.periods.forEach(function (period) {
      rows.push([{ text: dotted(period) }].concat(model.series.map(function (item) {
        var value = item.byPeriod[period];
        return value === undefined ? {} : { number: value };
      })));
    });
    return rows;
  }
  function workbookBytes(model) {
    var head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    var main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    var rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    var sheetRows = workbookRows(model).map(function (cells, rowIndex) {
      var body = cells.map(function (cell, columnIndex) {
        var ref = columnName(columnIndex) + (rowIndex + 1);
        if (cell.number !== undefined) return '<c r="' + ref + '"><v>' + cell.number + "</v></c>";
        if (cell.text === undefined) return "";
        return '<c r="' + ref + '" t="inlineStr"' + (cell.bold ? ' s="1"' : "") + '><is><t xml:space="preserve">' + xmlText(cell.text) + "</t></is></c>";
      }).join("");
      return '<row r="' + (rowIndex + 1) + '">' + body + "</row>";
    }).join("");
    var cols = '<cols><col min="1" max="1" width="16" customWidth="1"/><col min="2" max="' + Math.max(2, model.series.length + 1) + '" width="16" customWidth="1"/></cols>';
    return zipStore([
      ["[Content_Types].xml", head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
      ["_rels/.rels", head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ["xl/workbook.xml", head + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets><sheet name="검색어 트렌드" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ["xl/_rels/workbook.xml.rels", head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>'],
      ["xl/styles.xml", head + '<styleSheet xmlns="' + main + '"><fonts count="2"><font><sz val="11"/><name val="Malgun Gothic"/></font><font><b/><sz val="11"/><name val="Malgun Gothic"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'],
      ["xl/worksheets/sheet1.xml", head + '<worksheet xmlns="' + main + '">' + cols + "<sheetData>" + sheetRows + "</sheetData></worksheet>"]
    ]);
  }

  // ── 화면 ──
  function el(tag, className, content) {
    var node = window.document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function svgEl(parent, name, attrs, content) {
    var node = window.document.createElementNS(SVG_NS, name);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    if (content !== undefined) node.textContent = content;
    if (parent) parent.appendChild(node);
    return node;
  }
  function button(label, className) {
    var node = el("button", className, label);
    node.type = "button";
    return node;
  }

  function icon(name) {
    var paths = {
      search: "M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14M16 16l5 5",
      add: "M5 12h14M12 5v14",
      close: "M6 6l12 12M6 18L18 6",
      down: "M6 9l6 6 6-6",
      chart: "M3 4v16h18M6 15l5-6 4 3 6-7",
      table: "M3 4h18v16H3zM3 10h18M3 15h18M10 4v16",
      save: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
      upRight: "M5 19 18 6M6 6h12v12",
      downRight: "M5 5l13 13M6 18h12V6",
      eye: "M2 12c5-9 15-9 20 0-5 9-15 9-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
      hidden: "M3 3l18 18M9 6c5-2 10 1 13 6l-3 4M5 8l-3 4c3 5 8 8 14 6"
    };
    var svg = svgEl(null, "svg", { viewBox: "0 0 24 24", class: "mi-trend-icon", "aria-hidden": "true" });
    svgEl(svg, "path", { d: paths[name] });
    return svg;
  }
  function dot(slot) {
    var node = el("i", "mi-trend-key");
    node.style.setProperty("--series", series(slot));
    return node;
  }
  function segmentGroup(label, entries, active) {
    var group = el("div", "mi-trend-choices");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    entries.forEach(function (entry) {
      var option = button(entry[1]);
      option.setAttribute("data-value", entry[0]);
      press(option, entry[0] === active);
      group.appendChild(option);
    });
    return group;
  }
  function selectedValue(group) {
    var active = group.querySelector(".is-active");
    return active ? active.getAttribute("data-value") : "";
  }
  function press(node, selected) {
    node.classList.toggle("is-active", selected);
    node.setAttribute("aria-pressed", String(selected));
  }
  function activate(group, option) {
    Array.prototype.forEach.call(group.children, function (child) { press(child, child === option); });
  }
  function selectValue(group, value) { activate(group, group.querySelector('[data-value="' + value + '"]')); }

  var instanceId = 0;
  function mount(host, options) {
    var state = { view: "chart", hidden: Object.create(null), model: null, allPeriod: false, requestId: 0, controller: null, resizeTimer: 0, lastWidth: 0 };
    var nowMs = options.now || Date.now;
    var defaultEnd = latestDate(nowMs());
    var prefix = "mi-trend-" + (++instanceId) + "-";
    var opened = null;
    var manualUnit = false;
    var lastRequest = "";
    var failedRequest = "";
    var lastSlots = "";
    var lastSuccessAt = 0;
    var cursor = -1;
    var focusSlot = -1;
    var selectedSlot = -1;
    var leadSlot = -1;
    var mobile = false;
    var examples = ["캠핑 의자", "차량용 거치대", "필라테스", "단백질 쉐이크"];
    host.textContent = "";
    host.classList.add("mi-trend-root");

    var form = el("section", "mi-trend-form");
    form.setAttribute("aria-label", "조회 조건");
    var topicLine = el("div", "mi-trend-topic-line");
    var topicsRoot = el("div", "mi-trend-topics");
    topicsRoot.setAttribute("data-trend-topics", "");
    var topicRows = [];
    for (var slot = 0; slot < MAX_TOPICS; slot += 1) topicRows.push(createTopicRow(slot));
    topicLine.appendChild(topicsRoot);
    var addButton = button("주제어 추가", "mi-trend-add");
    addButton.insertBefore(icon("add"), addButton.firstChild);
    var entry = el("div", "mi-trend-entry");
    var quick = textInput("주제어 추가", "비교할 말을 넣고 Enter");
    entry.appendChild(icon("search"));
    entry.appendChild(quick);
    topicLine.appendChild(entry);
    topicLine.appendChild(addButton);
    form.appendChild(topicLine);

    var optionsRoot = el("div", "mi-trend-options");
    var filters = [];
    var periodGroup = filter("기간", PERIODS, "1y");
    var startInput = dateInput("시작일", presetStart("1y", defaultEnd));
    var endInput = dateInput("종료일", defaultEnd);
    var dates = el("div", "mi-trend-dates");
    dates.appendChild(field("시작일", startInput));
    dates.appendChild(field("종료일", endInput));
    dates.appendChild(doneButton());
    periodGroup.parentNode.appendChild(dates);
    var unitGroup = filter("단위", [["date", "일간"], ["week", "주간"], ["month", "월간"]], "week");
    var deviceGroup = filter("기기", [["", "전체"], ["mo", "모바일"], ["pc", "PC"]], "");
    var genderGroup = filter("성별", [["", "전체"], ["f", "여성"], ["m", "남성"]], "");
    var ageGroup = filter("연령", [["", "전체"]].concat(AGE_OPTIONS), "");
    ageGroup.parentNode.classList.add("mi-trend-ages");
    ageGroup.parentNode.appendChild(doneButton());
    var runButton = button("", "mi-trend-run");
    var runText = el("span", "", "조회");
    runButton.appendChild(icon("search"));
    runButton.appendChild(runText);
    optionsRoot.appendChild(runButton);
    form.appendChild(optionsRoot);
    var status = el("p", "mi-trend-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    form.appendChild(status);
    host.appendChild(form);

    var result = el("article", "mi-trend-result");
    var resultHead = el("div", "mi-trend-result-head");
    var titleWrap = el("div", "mi-trend-heading");
    titleWrap.appendChild(el("h2", "", "비교 결과"));
    var conditionsRoot = el("div", "mi-trend-conditions");
    titleWrap.appendChild(conditionsRoot);
    resultHead.appendChild(titleWrap);
    var actions = el("div", "mi-trend-actions");
    var viewGroup = segmentGroup("보기 방식", [["chart", "그래프"], ["table", "표"]], "chart");
    Array.prototype.forEach.call(viewGroup.children, function (node) {
      node.insertBefore(icon(node.getAttribute("data-value")), node.firstChild);
    });
    var saveButton = button("엑셀로 저장", "mi-trend-save");
    saveButton.insertBefore(icon("save"), saveButton.firstChild);
    actions.appendChild(viewGroup);
    actions.appendChild(saveButton);
    resultHead.appendChild(actions);
    var comparison = el("div", "mi-trend-comparison");
    var comparisonLabel = el("span");
    comparison.appendChild(comparisonLabel);
    comparison.appendChild(el("span", "", "가장 높은 때"));
    var cards = el("div", "mi-trend-series");
    var chart = el("div", "mi-trend-chart");
    var table = el("div", "mi-trend-table");
    table.tabIndex = 0;
    table.setAttribute("role", "region");
    table.setAttribute("aria-label", "날짜별 비교 결과");
    var shape = el("section", "mi-trend-shape");
    var empty = el("div", "mi-trend-empty");
    var retryMessage = el("div", "mi-trend-error");
    var retryButton = button("다시 조회", "mi-trend-retry");
    var source = el("div", "mi-trend-source");
    var sourceFull = el("span", "mi-trend-source-full");
    var sourceToggle = button("자세히", "mi-trend-source-toggle");
    sourceFull.id = prefix + "source";
    sourceToggle.setAttribute("aria-controls", sourceFull.id);
    sourceToggle.addEventListener("click", function () {
      expandSource(!source.classList.contains("is-expanded"));
    });
    source.appendChild(el("span", "mi-trend-source-short", "가장 높은 지점이 100인 상대 수치 · 네이버 데이터랩"));
    source.appendChild(sourceFull);
    source.appendChild(sourceToggle);
    [resultHead, comparison, cards, chart, table, shape, empty, source].forEach(function (node) { result.appendChild(node); });
    host.appendChild(result);
    var phone = window.matchMedia && window.matchMedia("(max-width: 760px)");
    orderSummary();

    function expandSource(expanded) {
      source.classList.toggle("is-expanded", expanded);
      sourceToggle.setAttribute("aria-expanded", String(expanded));
      sourceToggle.textContent = expanded ? "접기" : "자세히";
    }

    // 그래프는 그대로 두고 요약을 옮겨 화면 순서와 Tab 순서를 일치시킨다.
    function orderSummary() {
      if (!phone || mobile === phone.matches) return;
      mobile = phone.matches;
      var before = mobile ? shape : chart;
      var active = window.document.activeElement;
      var restore = cards.contains(active);
      focusSlot = -1;
      state.lastWidth = 0;
      result.insertBefore(comparison, before);
      result.insertBefore(cards, before);
      syncCards();
      if (restore) active.focus({ preventScroll: true });
    }

    function field(label, input) {
      var wrap = el("label", "mi-trend-field", label);
      wrap.appendChild(input);
      return wrap;
    }
    function textInput(label, placeholder) {
      var input = el("input", "mi-trend-input");
      input.type = "text";
      input.maxLength = 1300;
      input.autocomplete = "off";
      input.placeholder = placeholder;
      input.setAttribute("aria-label", label);
      return input;
    }
    function dateInput(label, value) {
      var input = el("input", "mi-trend-input");
      input.type = "date";
      input.min = MIN_DATE;
      input.max = defaultEnd;
      input.value = value;
      input.setAttribute("aria-label", label);
      return input;
    }
    function setStatus(message, tone) {
      status.textContent = message;
      status.classList.toggle("is-error", tone === "error");
      status.classList.toggle("is-silent", !tone);
    }
    function updateDirty() {
      var request = requestBody();
      var signature = JSON.stringify(request.body);
      var pendingTopic = Boolean(text(quick.value));
      var retry = !pendingTopic && signature === failedRequest;
      var dirty = !retry && (pendingTopic || signature !== lastRequest || request.slots.join(",") !== lastSlots);
      runButton.classList.toggle("is-retry", retry);
      runButton.classList.toggle("is-dirty", dirty);
      runButton.setAttribute("aria-label", runButton.disabled ? "조회 중" : dirty ? "조회, 조건 변경" : "조회");
    }
    function markDirty() {
      if (!runButton.disabled) setStatus("");
      updateDirty();
    }

    // 열린 창은 하나만 유지한다. 키보드로 창을 벗어나거나 바깥을 누르면 편집 초안을 버린다.
    function popup(trigger, id, label) {
      var panel = el("div", "mi-trend-pop");
      panel.id = prefix + id;
      panel.hidden = true;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", label);
      trigger.setAttribute("aria-controls", panel.id);
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-haspopup", "dialog");
      return panel;
    }
    function placePopup() {
      if (!opened) return;
      var box = form.getBoundingClientRect();
      var anchor = opened.trigger.getBoundingClientRect();
      var panel = opened.panel;
      var left = Math.max(0, Math.min(anchor.left - box.left, box.width - panel.offsetWidth));
      panel.style.left = left + "px";
      panel.style.top = (anchor.bottom - box.top + 7) + "px";
    }
    function outside(event) {
      if (opened && !opened.panel.contains(event.target) && !opened.trigger.contains(event.target)) closePopup(false);
    }
    function dismissPopup() { closePopup(false); }
    function closePopup(restoreFocus) {
      if (!opened) return;
      var previous = opened;
      opened = null;
      window.document.removeEventListener("click", outside, true);
      window.document.removeEventListener("focusin", outside, true);
      window.removeEventListener("resize", placePopup);
      window.removeEventListener("pagehide", dismissPopup);
      if (previous.observer) previous.observer.disconnect();
      previous.trigger.setAttribute("aria-expanded", "false");
      previous.panel.hidden = true;
      if (previous.cancel) previous.cancel();
      if (restoreFocus) previous.trigger.focus({ preventScroll: true });
    }
    function openPopup(trigger, panel, focus, cancel) {
      var same = opened && opened.trigger === trigger;
      closePopup(false);
      if (same) return;
      opened = { trigger: trigger, panel: panel, cancel: cancel };
      panel.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      placePopup();
      window.document.addEventListener("click", outside, true);
      window.document.addEventListener("focusin", outside, true);
      window.addEventListener("resize", placePopup);
      window.addEventListener("pagehide", dismissPopup);
      // 메뉴 전환과 화면 제거는 바깥 클릭이나 초점 이동 없이도 일어날 수 있다.
      if (typeof window.MutationObserver === "function") {
        var view = host.closest(".mi-view");
        opened.observer = new window.MutationObserver(function () {
          if (!panel.isConnected || (view && !view.classList.contains("is-active")) || host.closest("[hidden]")) dismissPopup();
        });
        for (var parent = host; parent; parent = parent.parentNode) {
          opened.observer.observe(parent, { childList: true, attributes: true, attributeFilter: ["hidden", "class"] });
        }
      }
      focus.focus();
    }
    host.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && event.repeat && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);
    form.addEventListener("keydown", function (event) {
      if (opened && event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        closePopup(true);
      }
    });
    function doneButton() {
      var done = button("적용", "mi-trend-apply");
      done.addEventListener("click", function () { closePopup(true); });
      return done;
    }

    // 다섯 쌍의 편집 필드를 유지해 색과 입력 순서가 바뀌지 않게 한다.
    function createTopicRow(index) {
      var wrap = el("div", "mi-trend-row");
      var edit = button("", "mi-trend-edit");
      var title = el("span", "mi-trend-name");
      var count = el("span", "mi-trend-count");
      edit.appendChild(dot(index));
      edit.appendChild(title);
      edit.appendChild(count);
      var clear = button("", "mi-trend-clear");
      clear.appendChild(icon("close"));
      var panel = popup(edit, "topic-" + index, "주제어 편집");
      panel.classList.add("mi-trend-editor");
      var name = textInput("주제어 " + (index + 1) + " 이름", "주제어");
      var keywords = textInput("주제어 " + (index + 1) + " 포함할 검색어", "쉼표로 나눠 입력 · 최대 20개");
      var apply = button("적용", "mi-trend-apply");
      var error = el("span", "mi-trend-error");
      error.setAttribute("role", "alert");
      panel.appendChild(field("주제어", name));
      panel.appendChild(field("포함할 검색어", keywords));
      panel.appendChild(error);
      panel.appendChild(apply);
      wrap.appendChild(edit);
      wrap.appendChild(panel);
      wrap.appendChild(clear);
      topicsRoot.appendChild(wrap);
      var row = { wrap: wrap, name: name, keywords: keywords, title: title, count: count, edit: edit, clear: clear, error: error, saved: null };
      edit.addEventListener("click", function () {
        if (row.saved) { closePopup(true); return; }
        error.textContent = "";
        row.saved = [name.value, keywords.value];
        openPopup(edit, panel, name, function () {
          if (row.saved) {
            name.value = row.saved[0];
            keywords.value = row.saved[1];
            row.saved = null;
          }
        });
      });
      function commit() {
        var terms = splitKeywords(keywords.value);
        if (!text(name.value) && !terms.length) {
          error.textContent = "주제어를 입력해 주세요.";
          name.focus();
          return;
        }
        if (terms.length > 20) {
          error.textContent = "포함할 검색어는 최대 20개입니다.";
          keywords.focus();
          return;
        }
        name.value = text(name.value);
        keywords.value = terms.join(", ");
        row.saved = null;
        syncTopics();
        closePopup(true);
        markDirty();
      }
      apply.addEventListener("click", commit);
      panel.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing && event.target.tagName === "INPUT") {
          event.preventDefault();
          commit();
        }
      });
      panel.addEventListener("input", function () {
        error.textContent = "";
        if (!row.saved) { syncTopics(); markDirty(); }
      });
      clear.addEventListener("click", function () {
        name.value = keywords.value = "";
        syncTopics();
        markDirty();
        (entry.hidden ? addButton : quick).focus();
      });
      return row;
    }
    function syncTopics(continueInput) {
      var used = 0;
      topicRows.forEach(function (row) {
        var terms = splitKeywords(row.keywords.value);
        var label = text(row.name.value) || terms[0] || "";
        var extras = terms.filter(function (term) { return term.toLowerCase() !== label.toLowerCase(); }).length;
        row.wrap.hidden = !label;
        if (label) used += 1;
        row.title.textContent = label;
        row.count.textContent = extras ? "외 " + extras + "개" : "";
        row.edit.title = label + (terms.length ? " · " + terms.join(", ") : "");
        row.clear.setAttribute("aria-label", label + " 지우기");
      });
      entry.classList.toggle("is-first", !used);
      entry.hidden = used === MAX_TOPICS || Boolean(used && !continueInput && !quick.value);
      addButton.hidden = used === MAX_TOPICS || !entry.hidden;
      Array.prototype.forEach.call(empty.querySelectorAll(".mi-trend-examples button"), function (example) {
        example.disabled = used === MAX_TOPICS || topicRows.some(function (row) { return row.title.textContent === example.textContent; });
      });
    }
    function addTopics(value, keepTyping) {
      var words = splitKeywords(value);
      var available = topicRows.filter(function (row) { return row.wrap.hidden; });
      if (!words.length) return false;
      if (words.length > available.length) {
        setStatus("주제어는 최대 5개입니다.", "error");
        if (!entry.hidden) quick.focus();
        return false;
      }
      words.forEach(function (word, index) { available[index].name.value = word; });
      quick.value = "";
      syncTopics(keepTyping);
      markDirty();
      if (keepTyping) (entry.hidden ? runButton : quick).focus();
      return true;
    }
    addButton.addEventListener("click", function () { syncTopics(true); quick.focus(); });
    quick.addEventListener("input", markDirty);
    quick.addEventListener("keydown", function (event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        addTopics(quick.value, true);
      } else if (event.key === "Escape") {
        quick.value = "";
        syncTopics();
        markDirty();
        if (!addButton.hidden) addButton.focus();
      }
    });
    quick.addEventListener("blur", function () {
      if (!text(quick.value)) { quick.value = ""; syncTopics(); }
    });

    function filter(label, entries, active) {
      var wrap = el("div", "mi-trend-filter");
      var trigger = button("", "mi-trend-trigger");
      var value = el("b");
      trigger.appendChild(el("span", "", label));
      trigger.appendChild(value);
      trigger.appendChild(icon("down"));
      var panel = popup(trigger, "filter-" + filters.length, label);
      var group = segmentGroup(label, entries, active);
      panel.appendChild(group);
      wrap.appendChild(trigger);
      wrap.appendChild(panel);
      optionsRoot.appendChild(wrap);
      filters.push({ group: group, trigger: trigger, value: value, initial: active });
      trigger.addEventListener("click", function () {
        if (group === periodGroup) refreshDateLimits();
        openPopup(trigger, panel, group.querySelector(".is-active"));
      });
      group.addEventListener("click", function (event) {
        var option = event.target.closest("button");
        if (!option) return;
        var key = option.getAttribute("data-value");
        if (group === ageGroup && key) {
          press(option, !option.classList.contains("is-active"));
          press(group.firstChild, !ageValues().length);
        } else activate(group, option);
        if (group === unitGroup) manualUnit = true;
        if (group === periodGroup && key !== "custom") {
          endInput.value = refreshDateLimits();
          startInput.value = presetStart(key, endInput.value);
        }
        updateFilters();
        markDirty();
        if (group === periodGroup && key === "custom") startInput.focus();
        else if (group !== ageGroup) closePopup(true);
      });
      return group;
    }
    function ageValues() {
      return Array.prototype.filter.call(ageGroup.children, function (child) {
        return child.classList.contains("is-active") && child.getAttribute("data-value");
      }).map(function (child) { return child.getAttribute("data-value"); });
    }
    function updateFilters() {
      var period = selectedValue(periodGroup);
      var autoUnit = defaultUnit(period, startInput.value, endInput.value);
      if (!manualUnit) selectValue(unitGroup, autoUnit);
      dates.hidden = period !== "custom";
      periodGroup.parentNode.classList.toggle("is-custom", !dates.hidden);
      filters.forEach(function (item) {
        var group = item.group;
        var labels = Array.prototype.map.call(group.querySelectorAll(".is-active"), function (option) { return option.textContent; });
        var value = labels.join(", ");
        item.value.textContent = labels.length > 1 ? labels[0] + " 외 " + (labels.length - 1) : value;
        item.trigger.title = group === periodGroup && !dates.hidden ? dotted(startInput.value) + " ~ " + dotted(endInput.value) : value;
        item.trigger.classList.toggle("is-set", selectedValue(group) !== (group === unitGroup ? autoUnit : item.initial));
      });
      placePopup();
    }
    [startInput, endInput].forEach(function (input) {
      function changeDate() {
        selectValue(periodGroup, "custom");
        updateFilters();
        markDirty();
      }
      input.addEventListener("input", changeDate);
      input.addEventListener("change", changeDate);
    });
    viewGroup.addEventListener("click", function (event) {
      var choice = event.target.closest("button");
      if (!choice) return;
      activate(viewGroup, choice);
      state.view = choice.getAttribute("data-value");
      showBody();
      if (state.view === "chart") draw(false);
    });

    function showBody() {
      var usable = state.model && state.model.periods.length;
      resultHead.hidden = !state.model;
      actions.hidden = !usable;
      chart.hidden = !usable || state.view !== "chart";
      table.hidden = !usable || state.view !== "table";
      comparison.hidden = !usable;
      cards.hidden = !usable;
      shape.hidden = !usable || !shape.firstChild;
      empty.hidden = Boolean(usable);
      source.hidden = !usable;
      saveButton.disabled = !usable;
    }
    function showEmpty(message) { empty.textContent = message; showBody(); }
    function showFailure(message, signature) {
      if (state.model) {
        setStatus(message + " 아래는 이전 조회 결과입니다.", "error");
        return;
      }
      failedRequest = signature;
      setStatus(message);
      retryMessage.textContent = message;
      if (!empty.contains(retryButton)) {
        showEmpty("");
        empty.appendChild(retryMessage);
        empty.appendChild(retryButton);
      }
    }
    function clearResult() {
      state.model = null;
      state.allPeriod = false;
      state.lastWidth = 0;
      failedRequest = "";
      cursor = focusSlot = selectedSlot = leadSlot = -1;
      state.hidden = Object.create(null);
      [conditionsRoot, comparisonLabel, cards, chart, table, shape, sourceFull, retryMessage].forEach(function (node) { node.textContent = ""; });
      expandSource(false);
      showEmpty("키워드를 넣어 비교해 보세요");
      var list = el("div", "mi-trend-examples");
      examples.forEach(function (word, index) {
        var example = button(word);
        example.insertBefore(dot(index), example.firstChild);
        example.addEventListener("click", function (event) {
          if (text(quick.value) && !addTopics(quick.value, false)) return;
          if (!example.disabled) addTopics(word, false);
          if (event.detail === 0 && example.disabled) {
            var next = example.nextElementSibling;
            while (next && next.disabled) next = next.nextElementSibling;
            if (!next) next = list.querySelector("button:enabled");
            (next || (addButton.hidden ? runButton : addButton)).focus();
          }
        });
        list.appendChild(example);
      });
      empty.appendChild(list);
    }
    function peakLabel(peak, unit) {
      if (!peak) return "–";
      var date = new Date(peak.time);
      var month = (date.getUTCMonth() + 1) + "월";
      var day = date.getUTCDate();
      if (unit === "week") return month + " " + ["첫째", "둘째", "셋째", "넷째", "다섯째"][Math.floor((day - 1) / 7)] + " 주";
      return unit === "month" ? date.getUTCFullYear() + "년 " + month : month + " " + day + "일";
    }
    function changeLabel(change, capped) {
      if (change === null) return "–";
      if (capped) return (change > 0 ? "+" : "-") + "300% 이상";
      return (change > 0 ? "+" : "") + change + "%";
    }
    // 휴대폰에서는 선택한 선을 강조하고, 큰 화면에서는 선의 표시 여부를 바꾼다.
    function syncCards() {
      Array.prototype.forEach.call(cards.children, function (card, index) {
        var item = state.model.series[index];
        var visible = !card.disabled && (mobile || !state.hidden[item.slot]);
        var selected = mobile ? selectedSlot === item.slot : visible;
        var action = mobile ? "선 강조" : visible ? "선 숨기기" : "선 표시하기";
        card.classList.toggle("is-off", !visible);
        card.setAttribute("aria-pressed", String(selected));
        var eye = card.querySelector(".mi-trend-eye");
        eye.textContent = "";
        if (!mobile && !card.disabled) eye.appendChild(icon(visible ? "eye" : "hidden"));
        var meta = card.querySelector(".mi-trend-meta");
        card.setAttribute("aria-label", [item.title, comparisonLabel.textContent, card.disabled ? "데이터 없음" : card.querySelector("strong").textContent,
          meta.firstChild.textContent, meta.lastChild.textContent, card.disabled ? "" : action].join(" "));
      });
    }
    function renderCards() {
      cards.textContent = "";
      focusSlot = selectedSlot = -1;
      var conditions = state.model.conditions;
      var unit = conditions.timeUnit;
      var last = lastFullMonth(ms(conditions.endDate));
      comparisonLabel.textContent = unit === "month" ? ((last - 1) % 12 + 1) + "월 대비 " + (last % 12 + 1) + "월" : "최근 4주, 그 전 4주 대비";
      cards.style.setProperty("--count", state.model.series.length);
      var five = state.model.series.length === MAX_TOPICS;
      cards.classList.toggle("is-five", five);
      state.model.series.forEach(function (item) {
        var hasData = item.points.length > 0;
        var card = button("", "mi-trend-card");
        card.disabled = !hasData;
        card.setAttribute("data-slot", String(item.slot));
        card.title = item.keywords.join(", ");
        var name = el("span", "mi-trend-card-name");
        name.appendChild(dot(item.slot));
        name.appendChild(el("b", "mi-trend-name", item.title));
        name.appendChild(el("span", "mi-trend-eye"));
        card.appendChild(name);
        var percent = changePercent(item.points, unit, conditions.endDate);
        var change = roundChange(percent);
        var capped = Math.abs(percent) > 300;
        var value = el("span", "mi-trend-card-value");
        var number = el("strong", "", changeLabel(change, capped));
        if (change) number.appendChild(icon(change > 0 ? "upRight" : "downRight"));
        if (capped) number.classList.add("is-capped");
        value.appendChild(number);
        if (!hasData) value.appendChild(el("span", "", "데이터 없음"));
        card.appendChild(value);
        var meta = el("span", "mi-trend-meta");
        var peak = el("span");
        peak.appendChild(el("span", "mi-trend-peak-label", five ? "최고 " : "가장 높은 때 "));
        peak.appendChild(el("b", "", peakLabel(item.peak, unit)));
        var avg = el("span", "mi-trend-average", "평균 ");
        avg.appendChild(el("b", "", hasData ? item.average.toFixed(1) : "–"));
        meta.appendChild(peak);
        meta.appendChild(avg);
        card.appendChild(meta);
        card.addEventListener("click", function () {
          if (mobile) {
            selectedSlot = selectedSlot === item.slot ? -1 : item.slot;
            syncCards();
            updateFocus();
            return;
          }
          state.hidden[item.slot] = !state.hidden[item.slot];
          syncCards();
          draw(false);
        });
        card.addEventListener("pointerenter", function () { if (hasData) setFocus(item.slot); });
        card.addEventListener("pointerleave", function () {
          var active = window.document.activeElement;
          setFocus(cards.contains(active) ? Number(active.getAttribute("data-slot")) : -1);
        });
        card.addEventListener("focus", function () { setFocus(item.slot); });
        card.addEventListener("blur", function () { setFocus(-1); });
        cards.appendChild(card);
      });
      syncCards();
    }

    function renderShape() {
      shape.textContent = "";
      var model = state.model;
      var conditions = model.conditions;
      if (monthIndex(ms(conditions.endDate)) - monthIndex(ms(conditions.startDate)) < 11) return;
      var heading = el("div", "mi-trend-heading");
      heading.appendChild(el("h3", "", "월별 모양"));
      heading.appendChild(el("span", "", "행마다 가장 높은 달이 100"));
      shape.appendChild(heading);
      var grid = el("div", "mi-trend-months");
      grid.setAttribute("role", "table");
      grid.setAttribute("aria-label", "월별 모양");
      var head = el("div", "mi-trend-month-head");
      head.setAttribute("role", "row");
      for (var i = 0; i <= 12; i += 1) {
        var column = el("span", "", i ? i + "월" : "");
        column.setAttribute("role", "columnheader");
        head.appendChild(column);
      }
      grid.appendChild(head);
      model.series.forEach(function (item) {
        var line = el("div", "mi-trend-month-row");
        line.setAttribute("role", "row");
        var label = el("div", "mi-trend-month-name");
        label.setAttribute("role", "rowheader");
        label.title = item.title;
        label.appendChild(dot(item.slot));
        label.appendChild(el("span", "mi-trend-name", item.title));
        line.appendChild(label);
        var buttons = [];
        monthShape(item.points, conditions).forEach(function (v, index) {
          var cell = el("div", "mi-trend-month");
          var month = (index + 1) + "월";
          var score = v === null ? "–" : String(v);
          cell.setAttribute("role", "cell");
          cell.setAttribute("aria-label", month + " " + score);
          var block = el("b", "", score);
          cell.appendChild(block);
          if (v !== null) {
            block.setAttribute("data-level", v === 100 ? 10 : Math.floor(v / 10));
            var reveal = button("", "mi-trend-reveal");
            reveal.setAttribute("aria-label", item.title + " " + month + " " + score);
            reveal.tabIndex = buttons.length ? -1 : 0;
            reveal.addEventListener("click", function () { reveal.focus({ preventScroll: true }); });
            reveal.addEventListener("focus", function () {
              buttons.forEach(function (node) { node.tabIndex = node === reveal ? 0 : -1; });
            });
            buttons.push(reveal);
            cell.appendChild(reveal);
          }
          line.appendChild(cell);
        });
        // 휴대폰에서는 한 주제어에 한 번만 Tab으로 들어가고, 좌우 키로 달을 훑는다.
        line.addEventListener("keydown", function (event) {
          var index = buttons.indexOf(event.target);
          if (index < 0 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          var next = buttons[index + (event.key === "ArrowRight" ? 1 : -1)];
          if (next) next.focus();
        });
        grid.appendChild(line);
      });
      shape.appendChild(grid);
    }

    function setFocus(slot) {
      if (mobile) return;
      focusSlot = slot;
      updateFocus();
    }
    function updateFocus() {
      var slot = mobile ? selectedSlot : focusSlot;
      if (!mobile && state.hidden[slot]) slot = -1;
      chart.classList.toggle("is-focus", slot >= 0);
      chart.classList.toggle("is-overview", slot < 0 && leadSlot >= 0);
      if (slot < 0) slot = leadSlot;
      Array.prototype.forEach.call(chart.querySelectorAll("[data-series-slot]"), function (node) {
        node.classList.toggle("is-focus", Number(node.getAttribute("data-series-slot")) === slot);
      });
    }

    function renderTable() {
      table.textContent = "";
      var model = state.model;
      var grid = el("table");
      var head = el("thead");
      var headRow = el("tr");
      headRow.appendChild(el("th", "", "날짜"));
      model.series.forEach(function (item) {
        var heading = el("th", "", item.title);
        heading.insertBefore(dot(item.slot), heading.firstChild);
        headRow.appendChild(heading);
      });
      head.appendChild(headRow);
      grid.appendChild(head);
      var body = el("tbody");
      for (var index = model.periods.length - 1; index >= 0; index -= 1) {
        var row = el("tr");
        row.appendChild(el("td", "", dotted(model.periods[index])));
        for (var column = 0; column < model.series.length; column += 1) {
          var value = model.series[column].byPeriod[model.periods[index]];
          row.appendChild(el("td", "", value === undefined ? "–" : value.toFixed(1)));
        }
        body.appendChild(row);
      }
      grid.appendChild(body);
      table.appendChild(grid);
    }

    function draw(animate, resizing) {
      var model = state.model;
      if (!model || state.view !== "chart" || !model.periods.length) return;
      var width = chart.clientWidth;
      // 화면이 숨겨져 있으면 그리지 못한다. 다시 보일 때 새 결과로 그리도록 표시해 둔다.
      if (!width) { state.lastWidth = 0; return; }
      state.lastWidth = width;
      var strip = mobile;
      var shown = model.series.filter(function (item) { return (strip || !state.hidden[item.slot]) && item.points.length; });
      // 최고점 글자 자리를 값 띠와 공유한다. 손을 댈 때 그래프가 밀리지 않게 한다.
      var twoRows = strip && shown.length === MAX_TOPICS;
      var height = width < 530 ? 274 : width < 820 ? 330 : 364;
      var left = 34;
      var top = twoRows ? 50 : 36;
      var bottom = 32;
      var unit = model.conditions.timeUnit;
      var refocus = resizing && chart.contains(window.document.activeElement);
      var resume = resizing ? cursor : -1;
      cursor = -1;
      chart.textContent = "";
      var svg = svgEl(null, "svg", { viewBox: "0 0 " + width + " " + height, height: height, role: "img", tabindex: "0", "aria-label": "주제어별 검색어 트렌드 그래프. 표 보기에서 값을 확인할 수 있습니다." });
      chart.appendChild(svg);
      chart.classList.toggle("is-many", shown.length >= 4);
      var labels = width >= 530 && shown.length;
      var right = labels ? Math.min(148, Math.floor(width * 0.2)) : 10;
      var defs = svgEl(svg, "defs");
      function fitText(node, label, suffix, room) {
        var short = label.slice(0, 32);
        do {
          node.textContent = short + (short.length < label.length ? "…" : "") + suffix;
          if (!short || node.getComputedTextLength() <= room) break;
          short = short.slice(0, -1);
        } while (true);
      }
      var firstTime = model.times[0];
      var lastTime = model.times[model.times.length - 1];
      function x(time) { return left + (lastTime > firstTime ? (time - firstTime) / (lastTime - firstTime) : 0.5) * (width - left - right); }
      function y(value) { return top + (1 - value / 100) * (height - top - bottom); }
      [0, 25, 50, 75, 100].forEach(function (tick) {
        svgEl(svg, "line", { x1: left, x2: width - right, y1: y(tick), y2: y(tick), class: tick === 0 ? "mi-trend-baseline" : "mi-trend-gridline" });
        svgEl(svg, "text", { x: left - 8, y: y(tick) + 4, "text-anchor": "end", class: "mi-trend-axis" }, String(tick));
      });
      var minGap = width < 560 ? 62 : 52;
      var lastLabel = -999;
      xTicks(model.periods).forEach(function (tick) {
        var at = x(model.times[tick.index]);
        if (at - lastLabel < minGap || at > width - right - 14) return;
        lastLabel = at;
        if (tick.major) svgEl(svg, "line", { x1: at, x2: at, y1: top, y2: height - bottom, class: "mi-trend-gridline" });
        svgEl(svg, "text", { x: at, y: height - 9, "text-anchor": "middle", class: "mi-trend-axis" }, tick.label);
      });

      var ordered = shown.slice().sort(function (a, b) { return b.average - a.average; });
      leadSlot = state.allPeriod && model.series.length >= 4 && ordered.length ? ordered[0].slot : -1;
      var totalPoints = shown.reduce(function (max, item) { return Math.max(max, item.points.length); }, 0);
      var target = Math.max(60, Math.round((width - left - right) / 2.6));
      var dense = totalPoints > target;
      ordered.forEach(function (item) {
        var segments = segmentsOf(item.points, unit);
        var lineD = "";
        var areaD = "";
        segments.forEach(function (segment) {
          if (segment.length === 1) {
            var dot = svgEl(svg, "circle", { cx: x(segment[0].time), cy: y(segment[0].value), r: 2.5, class: "mi-trend-dot", "data-series-slot": item.slot });
            dot.style.setProperty("--series", series(item.slot));
            return;
          }
          var values = segment.map(function (point) { return point.value; });
          var keep = item.peak ? segment.indexOf(item.peak) : -1;
          var budget = Math.max(3, Math.round(target * segment.length / item.points.length));
          var points = thinIndices(values, budget, keep).map(function (index) { return [x(segment[index].time), y(segment[index].value)]; });
          var path = dense ? linePath(points) : curvePath(points);
          lineD += path;
          areaD += path + "L" + points[points.length - 1][0].toFixed(1) + "," + y(0).toFixed(1) + "L" + points[0][0].toFixed(1) + "," + y(0).toFixed(1) + "Z";
        });
        if (!lineD) return;
        var gradientId = prefix + "fill-" + item.slot;
        var gradient = svgEl(defs, "linearGradient", { id: gradientId, x1: 0, y1: 0, x2: 0, y2: 1 });
        svgEl(gradient, "stop", { offset: "0%", "stop-color": series(item.slot), "stop-opacity": 0.16 });
        svgEl(gradient, "stop", { offset: "100%", "stop-color": series(item.slot), "stop-opacity": 0.01 });
        svgEl(svg, "path", { d: areaD, fill: "url(#" + gradientId + ")", class: "mi-trend-area" + (shown.length === 1 ? " is-single" : ""), "data-series-slot": item.slot });
        var attrs = { d: lineD, class: "mi-trend-line-path" + (dense ? " is-dense" : "") + (animate ? " is-drawing" : ""), "data-series-slot": item.slot };
        if (animate) attrs.pathLength = "1";
        var line = svgEl(svg, "path", attrs);
        line.style.setProperty("--series", series(item.slot));
      });

      // 끝점을 값 순서로 놓고 위·아래로 한 번씩 밀어 같은 값에서도 이름이 겹치지 않게 한다.
      if (labels) {
        var ends = shown.map(function (item) {
          var point = item.points[item.points.length - 1];
          return { item: item, x: x(point.time), y: y(point.value) };
        }).sort(function (a, b) { return a.y - b.y; });
        var edge = width - right;
        var gap = 22;
        var floor = height - bottom;
        ends.forEach(function (end, i) { end.at = Math.max(end.y, i ? ends[i - 1].at + gap : top); });
        ends.slice().reverse().forEach(function (end) {
          end.at = Math.min(end.at, floor);
          floor = end.at - gap;
          var group = svgEl(svg, "g", { class: "mi-trend-end", "data-series-slot": end.item.slot });
          group.style.setProperty("--series", series(end.item.slot));
          svgEl(group, "circle", { cx: end.x, cy: end.y, r: 3.5 });
          if (end.x < edge - 1) {
            svgEl(group, "path", { d: linePath([[end.x + 4, end.y], [edge + 4, end.y]]), "stroke-dasharray": "2 5", opacity: 0.55 });
          }
          svgEl(group, "path", { d: linePath([[edge + 4, end.y], [edge + 18, end.at], [edge + 24, end.at]]) });
          var name = svgEl(group, "text", { x: edge + 29, y: end.at + 4 });
          fitText(name, end.item.title, "", right - 31);
          svgEl(group, "title", {}, end.item.title);
        });
      }
      var top1 = shown.reduce(function (best, item) { return !best || item.peak.value > best.peak.value ? item : best; }, null);
      if (top1) {
        var peakX = x(top1.peak.time);
        var peakY = y(top1.peak.value);
        var peakGroup = svgEl(svg, "g", { class: "mi-trend-peak", "data-series-slot": top1.slot });
        var peakDot = svgEl(peakGroup, "circle", { cx: peakX, cy: peakY, r: 4.5 });
        peakDot.style.setProperty("--series", series(top1.slot));
        var caption = svgEl(peakGroup, "text", { y: peakY - 13, "text-anchor": "middle" });
        fitText(caption, top1.title, " 최고 " + dotted(top1.peak.period), width - left - right - 8);
        var radius = caption.getComputedTextLength() / 2 + 2;
        caption.setAttribute("x", Math.max(left + radius, Math.min(peakX, width - right - radius)));
      }

      var hover = svgEl(svg, "g", { visibility: "hidden" });
      var guide = svgEl(hover, "line", { y1: top, y2: height - bottom, class: "mi-trend-guide" });
      var dots = shown.map(function (item) {
        var dot = svgEl(hover, "circle", { r: 4, class: "mi-trend-hover-dot" });
        dot.style.setProperty("--series", series(item.slot));
        return dot;
      });
      svgEl(svg, "rect", { x: left, y: top, width: width - left - right, height: height - top - bottom, class: "mi-trend-hit" });
      if (width < 560 && model.periods.length > 400) chart.appendChild(el("p", "mi-trend-hint", "기간이 길면 주간이나 월간으로 볼 때 더 잘 보입니다."));
      var tip = el("div", "mi-trend-tip");
      tip.setAttribute("role", "status");
      tip.hidden = true;
      chart.appendChild(tip);
      var tipDate = el("b");
      tip.appendChild(tipDate);
      if (strip) {
        tip.classList.add("is-strip");
        tip.classList.toggle("is-four", shown.length === 4);
        tip.classList.toggle("is-two-rows", twoRows);
        tip.style.setProperty("--count", shown.length);
      }
      var readings = shown.map(function (item) {
        var row = el("div");
        var value = el("strong");
        row.appendChild(dot(item.slot));
        row.appendChild(el("span", "mi-trend-name", item.title));
        row.appendChild(value);
        tip.appendChild(row);
        return { row: row, value: value, item: item };
      });

      function show(index) {
        if (cursor === index) return;
        cursor = index;
        var period = model.periods[index];
        var at = x(model.times[index]);
        tipDate.textContent = dotted(period);
        hover.setAttribute("visibility", "visible");
        guide.setAttribute("x1", at);
        guide.setAttribute("x2", at);
        shown.forEach(function (item, position) {
          var value = item.byPeriod[period];
          readings[position].value.textContent = value === undefined ? "–" : value.toFixed(1);
          dots[position].setAttribute("visibility", value === undefined ? "hidden" : "inherit");
          dots[position].setAttribute("cx", at);
          if (value !== undefined) dots[position].setAttribute("cy", y(value));
        });
        tip.hidden = false;
        // 훑는 동안 휴대폰은 주제어 순서를 고정하고 큰 화면만 값 순으로 정렬한다.
        if (strip) return;
        readings.slice().sort(function (a, b) {
          var left1 = a.item.byPeriod[period];
          var right1 = b.item.byPeriod[period];
          return (right1 === undefined ? -1 : right1) - (left1 === undefined ? -1 : left1);
        }).forEach(function (reading) { tip.appendChild(reading.row); });
        var place = at + 14;
        if (place + tip.offsetWidth > width) place = at - tip.offsetWidth - 14;
        tip.style.left = Math.max(0, place) + "px";
        tip.style.top = top + 4 + "px";
      }
      function hide() { cursor = -1; hover.setAttribute("visibility", "hidden"); tip.hidden = true; }
      function inspect(event) {
        if (!shown.length) return;
        var box = svg.getBoundingClientRect();
        var ratio = (event.clientX - box.left - left) / Math.max(1, box.width - left - right);
        show(nearestIndex(model.times, firstTime + Math.max(0, Math.min(1, ratio)) * (lastTime - firstTime)));
      }
      svg.addEventListener("pointermove", inspect);
      svg.addEventListener("pointerdown", function (event) {
        if (event.pointerType === "touch") svg.focus({ preventScroll: true });
        inspect(event);
      });
      svg.addEventListener("pointerleave", function (event) {
        if (event.pointerType !== "touch" && window.document.activeElement !== svg) hide();
      });
      svg.addEventListener("pointercancel", hide);
      svg.addEventListener("blur", hide);
      svg.addEventListener("keydown", function (event) {
        if (event.key === "Escape") { hide(); return; }
        if (!shown.length || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        var next = cursor < 0 ? model.periods.length - 1 : cursor + (event.key === "ArrowLeft" ? -1 : 1);
        show(Math.max(0, Math.min(model.periods.length - 1, next)));
      });
      updateFocus();
      if (refocus) svg.focus({ preventScroll: true });
      if (shown.length && resume >= 0 && resume < model.periods.length) show(resume);
    }

    function requestBody() {
      var topics = [];
      var slots = [];
      topicRows.forEach(function (row, index) {
        var name = text(row.saved ? row.saved[0] : row.name.value);
        var keywords = splitKeywords(row.saved ? row.saved[1] : row.keywords.value);
        if (!name && !keywords.length) return;
        topics.push({ name: name, keywords: keywords });
        slots.push(index);
      });
      return {
        slots: slots,
        body: { topics: topics, startDate: startInput.value, endDate: endInput.value, timeUnit: selectedValue(unitGroup), device: selectedValue(deviceGroup), gender: selectedValue(genderGroup), ages: ageValues() }
      };
    }

    // 페이지를 자정 넘겨 열어 두어도 달력의 마지막 날이 새 어제를 따라가게 한다.
    function refreshDateLimits() {
      var latest = latestDate(nowMs());
      startInput.max = latest;
      endInput.max = latest;
      return latest;
    }
    function setBusy(busy) {
      runButton.disabled = busy;
      // 재시도 중에도 초점을 유지하도록 disabled 대신 클릭 처리기에서 중복을 막는다.
      retryButton.setAttribute("aria-disabled", String(busy));
      runText.textContent = busy ? "조회 중" : "조회";
      result.setAttribute("aria-busy", String(busy));
      result.classList.toggle("is-busy", Boolean(busy && state.model));
      updateDirty();
    }

    function renderResult(animate) {
      renderCards();
      renderTable();
      renderShape();
      showBody();
      draw(animate);
    }

    // 같은 검색어를 다른 위치에 다시 넣은 경우, 요청 없이 기존 결과의 색만 맞춘다.
    function syncResultSlots(slots, allPeriod) {
      if (slots.join(",") === lastSlots && state.allPeriod === allPeriod) return;
      state.allPeriod = allPeriod;
      var hidden = Object.create(null);
      state.model.series.forEach(function (item, index) {
        var slot = slots[index] === undefined ? index : slots[index];
        hidden[slot] = state.hidden[item.slot];
        item.slot = slot;
      });
      lastSlots = slots.join(",");
      state.hidden = hidden;
      if (state.model.periods.length) renderResult(false);
      updateDirty();
    }

    async function run() {
      // 진행 중인 조회는 입력 검사 전에 무효로 한다. 늦게 온 앞 응답이 새 안내를 덮지 않게 한다.
      var id = state.requestId + 1;
      state.requestId = id;
      if (state.controller) state.controller.abort();
      state.controller = null;
      setBusy(false);
      closePopup(false);
      refreshDateLimits();
      if (text(quick.value) && !addTopics(quick.value, false)) return;
      var request = requestBody();
      if (!request.body.topics.length) { setStatus("주제어를 1개 이상 입력해 주세요.", "error"); return; }
      if (request.body.topics.some(function (topic) { return topic.keywords.length > 20; })) { setStatus("포함할 검색어는 최대 20개입니다.", "error"); return; }
      if (!request.body.startDate || !request.body.endDate || request.body.startDate > request.body.endDate) { setStatus("기간을 다시 확인해 주세요. 시작일은 종료일보다 앞이어야 합니다.", "error"); return; }
      if (request.body.startDate < MIN_DATE || request.body.endDate > endInput.max) { setStatus("2016년 1월 이후 조회할 수 있습니다. 종료일은 어제까지 선택합니다.", "error"); return; }
      var signature = JSON.stringify(request.body);
      var allPeriod = selectedValue(periodGroup) === "all";
      var elapsed = nowMs() - lastSuccessAt;
      if (state.model && signature === lastRequest && elapsed >= 0 && elapsed < 3000) {
        syncResultSlots(request.slots, allPeriod);
        return;
      }
      var controller = typeof window.AbortController === "function" ? new window.AbortController() : null;
      state.controller = controller;
      setBusy(true);
      setStatus("네이버 데이터를 불러오는 중입니다.");
      if (empty.contains(retryButton)) retryMessage.textContent = status.textContent;
      try {
        var response = await options.post(options.apiUrl, request.body, controller ? controller.signal : undefined);
        if (id !== state.requestId) return;
        if (!response.ok || !response.payload || response.payload.ok !== true) {
          var failure = response.payload && response.payload.message ? response.payload.message : "조회하지 못했습니다. 잠시 뒤 다시 조회해 주세요.";
          showFailure(failure, signature);
          return;
        }
        state.hidden = Object.create(null);
        state.lastWidth = 0;
        state.model = buildModel(response.payload, request.slots);
        state.allPeriod = allPeriod;
        cursor = -1;
        failedRequest = "";
        empty.textContent = "";
        lastRequest = signature;
        lastSlots = request.slots.join(",");
        lastSuccessAt = nowMs();
        conditionsRoot.textContent = "";
        conditionTexts(state.model.conditions).forEach(function (label, index) {
          if (index < 2 || !/ 전체$/.test(label)) conditionsRoot.appendChild(el("span", "", label));
        });
        var unit = state.model.conditions.timeUnit;
        expandSource(false);
        sourceFull.textContent = "가장 높은 지점을 100으로 놓은 상대 수치입니다. 기간이나 범위를 바꾸면 100의 기준도 달라지므로 다른 조회의 숫자와 직접 비교할 수 없습니다." + (unit === "date" ? "" : " 첫 구간과 마지막 구간은 일부 날짜만 포함될 수 있습니다.") + " 출처: 네이버 데이터랩.";
        if (!state.model.periods.length) {
          cards.textContent = "";
          chart.textContent = "";
          table.textContent = "";
          shape.textContent = "";
          showEmpty("이 조건에 해당하는 데이터가 없습니다. 기간이나 검색어를 바꿔 다시 조회해 주세요.");
          setStatus("이 조건에 해당하는 데이터가 없습니다.");
          return;
        }
        var missing = state.model.series.filter(function (item) { return !item.points.length; }).map(function (item) { return item.title; });
        setStatus(missing.length ? "데이터가 없는 주제어가 있습니다: " + missing.join(", ") : "조회를 마쳤습니다.", missing.length ? "error" : "");
        renderResult(true);
      } catch (error) {
        if (id !== state.requestId || (error && error.name === "AbortError")) return;
        var expired = error && /session/.test(String(error.message));
        var message = expired ? "로그인 상태를 확인하지 못했습니다. 다시 로그인한 뒤 조회해 주세요." : "조회하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 조회해 주세요.";
        showFailure(message, signature);
      } finally {
        if (id === state.requestId) { setBusy(false); state.controller = null; }
      }
    }
    runButton.addEventListener("click", run);
    retryButton.addEventListener("click", function () {
      if (runButton.disabled) return;
      retryButton.focus({ preventScroll: true });
      run();
    });

    saveButton.addEventListener("click", function () {
      if (!state.model || !state.model.periods.length) return;
      try {
        var blob = new window.Blob([workbookBytes(state.model)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        var url = window.URL.createObjectURL(blob);
        var link = el("a");
        link.href = url;
        link.download = "검색어트렌드_" + state.model.conditions.startDate.replace(/-/g, "") + "-" + state.model.conditions.endDate.replace(/-/g, "") + ".xlsx";
        window.document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(function () { window.URL.revokeObjectURL(url); }, 1000);
        setStatus("엑셀 파일을 저장했습니다.");
      } catch (error) {
        setStatus("엑셀 파일을 만들지 못했습니다. 다시 눌러 주세요.", "error");
      }
    });

    function reset() {
      state.requestId += 1;
      if (state.controller) state.controller.abort();
      state.controller = null;
      closePopup(false);
      manualUnit = false;
      quick.value = "";
      topicRows.forEach(function (row) {
        row.name.value = "";
        row.keywords.value = "";
        row.error.textContent = "";
      });
      var end = refreshDateLimits();
      endInput.value = end;
      startInput.value = presetStart("1y", end);
      filters.forEach(function (item) { selectValue(item.group, item.initial); });
      updateFilters();
      selectValue(viewGroup, "chart");
      state.view = "chart";
      clearResult();
      syncTopics();
      lastRequest = JSON.stringify(requestBody().body);
      lastSlots = "";
      lastSuccessAt = 0;
      setBusy(false);
      setStatus("");
    }

    if (typeof window.ResizeObserver === "function") {
      new window.ResizeObserver(function () {
        if (opened && !result.clientWidth) dismissPopup();
        orderSummary();
        window.clearTimeout(state.resizeTimer);
        state.resizeTimer = window.setTimeout(function () {
          if (chart.clientWidth && chart.clientWidth !== state.lastWidth) draw(false, true);
        }, 120);
      }).observe(result);
    }
    reset();
    return { reset: reset, run: run };
  }

  // 세션을 확인해 CSRF 값을 받은 뒤 보낸다. 값은 메모리에서만 쓰고 저장·표시하지 않는다.
  function createPost(fetcher, sessionUrl, sessionKey) {
    return async function (url, body, signal) {
      var initial = sessionKey();
      if (!initial) throw new Error("session_required");
      var sessionResponse = await fetcher(sessionUrl, { method: "GET", cache: "no-store", credentials: "same-origin", signal: signal });
      var sessionPayload = await sessionResponse.json();
      if (sessionKey() !== initial) throw new Error("session_changed");
      var session = sessionPayload && sessionPayload.session;
      if (!sessionResponse.ok || !session || ["owner", "team", "client"].indexOf(session.role) < 0) throw new Error("session_required");
      var response = await fetcher(url, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        signal: signal,
        headers: { "content-type": "application/json", "x-mi-csrf": String(session.csrfToken || "") },
        body: JSON.stringify(body)
      });
      var payload = await response.json().catch(function () { return null; });
      if (sessionKey() !== initial) throw new Error("session_changed");
      return { ok: response.ok, status: response.status, payload: payload };
    };
  }

  // 같은 브라우저에서 코드만 바꿔 다른 광고주로 들어가도 로그인 표시는 그대로다. 세션 값으로 계정을 구분한다.
  function createIdentity(fetcher, sessionUrl) {
    return async function () {
      var response = await fetcher(sessionUrl, { method: "GET", cache: "no-store", credentials: "same-origin" });
      var payload = await response.json();
      var session = payload && payload.session;
      if (!response.ok || !session || !session.role) return "";
      return JSON.stringify([session.role, session.scopeKey || "", session.clientId || "", session.teamId || ""]);
    };
  }

  function bootstrap() {
    var doc = window.document;
    if (!doc || typeof window.fetch !== "function") return;
    var root = doc.getElementById("mi-admin") || doc.getElementById("mi-clean");
    var host = root && root.querySelector("[data-search-trend]");
    if (!host || host.getAttribute("data-search-trend-mounted") === "true") return;
    var epoch = 1;
    function sessionKey() { return root.classList.contains("is-authed") && !root.classList.contains("is-locked") ? String(epoch) : ""; }
    var hostname = window.location && window.location.hostname;
    var base = hostname === "localhost" || hostname === "127.0.0.1" ? "http://127.0.0.1:8790" : "";
    var controller = mount(host, {
      post: createPost(function (url, options) { return window.fetch(url, options); }, base + "/api/session", sessionKey),
      apiUrl: base + API_PATH
    });
    host.setAttribute("data-search-trend-mounted", "true");
    var identityOf = createIdentity(function (url, options) { return window.fetch(url, options); }, base + "/api/session");
    var knownIdentity = "";
    var identitySeq = 0;
    function checkIdentity() {
      if (!sessionKey()) return;
      var seq = identitySeq + 1;
      identitySeq = seq;
      identityOf().then(function (identity) {
        if (seq !== identitySeq || !identity) return;
        if (knownIdentity && identity !== knownIdentity) { epoch += 1; controller.reset(); }
        knownIdentity = identity;
      }).catch(function () { /* 확인 실패는 다음 기회에 다시 본다 */ });
    }
    window.addEventListener("mi:rank-auth-ready", checkIdentity);
    var view = host.closest(".mi-view");
    if (view && typeof window.MutationObserver === "function") {
      new window.MutationObserver(function () { if (view.classList.contains("is-active")) checkIdentity(); }).observe(view, { attributes: true, attributeFilter: ["class"] });
    }
    checkIdentity();
    // 로그아웃·계정 전환 때 입력과 결과를 비운다. 다음 사람이 앞 계정의 조회를 보면 안 된다.
    if (typeof window.MutationObserver === "function") {
      new window.MutationObserver(function (records) {
        var now = root.classList.contains("is-authed") + ":" + root.classList.contains("is-locked");
        var changed = records.some(function (record) {
          var previous = " " + String(record.oldValue || "") + " ";
          return (previous.indexOf(" is-authed ") >= 0) + ":" + (previous.indexOf(" is-locked ") >= 0) !== now;
        });
        if (changed) { epoch += 1; knownIdentity = ""; controller.reset(); checkIdentity(); }
      }).observe(root, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    }
  }

  window.MomentSearchTrend = {
    mount: mount,
    buildModel: buildModel,
    segmentsOf: segmentsOf,
    thinIndices: thinIndices,
    xTicks: xTicks,
    presetStart: presetStart,
    latestDate: latestDate,
    splitKeywords: splitKeywords,
    recentChange: recentChange,
    monthShape: monthShape,
    defaultUnit: defaultUnit,
    conditionTexts: conditionTexts,
    workbookRows: workbookRows,
    workbookBytes: workbookBytes
  };
  if (window.document) {
    if (window.document.readyState === "loading") window.document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
    else bootstrap();
  }
}());
