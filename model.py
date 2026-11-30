import json, io
import numpy as np
import openpyxl

book = None
codes = []
names = []
L = None
M = None
V = None
sheets = []
valid = False

def emit(x):
    return json.dumps(x, ensure_ascii=False, allow_nan=False)

def _is_sector_code(val):
    if val is None:
        return False
    s = str(val).strip()
    if not s:
        return False
    if s.isdigit():
        return int(s) < 9000
    exclude = {'합계', '총계', '중간투입계', '부가가치계', '총투입액', '수입', '관세', '소계'}
    return s not in exclude and not s.startswith('9')

def initialize(raw):
    global book, codes, names, L, M, V, sheets, valid
    wb = openpyxl.load_workbook(io.BytesIO(bytes(raw)), read_only=True, data_only=True)
    book = {s: list(wb[s].values) for s in wb.sheetnames}
    wb.close()
    sheets = list(book)

    if '국산투입계수(Ad)' not in book:
        raise ValueError("표준 한국은행 투입산출표 시트('국산투입계수(Ad)')를 찾을 수 없습니다.")

    base = book['국산투입계수(Ad)']
    raw_cols = base[4][2:]
    codes = [str(c).strip() for c in raw_cols if _is_sector_code(c)]
    if len(codes) < 5 or len(set(codes)) != len(codes):
        raise ValueError(f'유효한 산업 코드 열을 추출하지 못했습니다. (탐지된 수: {len(codes)})')

    nm = {str(r[0]).strip(): str(r[1]).strip() for r in base[6:] if r and len(r) > 1 and r[0] is not None}
    names = [nm.get(c, c) for c in codes]

    def matrix(sheet_name):
        rows = book[sheet_name]
        ri = {str(r[0]).strip(): i for i, r in enumerate(rows) if r and r[0] is not None}
        ci = {str(c).strip(): i for i, c in enumerate(rows[4]) if c is not None}
        a = np.array([[rows[ri[c]][ci[k]] for k in codes] for c in codes], dtype=float)
        if not np.isfinite(a).all():
            raise ValueError(f'{sheet_name}: 비수치 또는 결측 데이터가 포함되어 있습니다.')
        return a

    L = matrix('생산유발계수')
    M = matrix('수입유발계수')
    V = matrix('부가가치유발계수')
    ad = matrix('국산투입계수(Ad)')
    am = matrix('수입투입계수(Am)')

    rows_a = book['총투입계수(A)']
    ci_a = {str(c).strip(): i for i, c in enumerate(rows_a[4]) if c is not None}
    vr = next((r for r in rows_a[6:] if r and str(r[0]).strip() == '9690'), None)
    if vr is None:
        vr = next((r for r in rows_a[6:] if r and len(r) > 1 and '부가가치계' in str(r[1]).replace(' ', '')), None)
    if vr is None:
        raise ValueError("총투입계수(A) 시트에서 부가가치계 행을 찾을 수 없습니다.")

    v = np.array([vr[ci_a[c]] for c in codes], dtype=float)

    residuals = {
        '생산유발_항등식_잔차((I-Ad)L - I)': float(np.max(np.abs((np.eye(len(codes)) - ad) @ L - np.eye(len(codes))))),
        '수입유발_항등식_잔차(Am·L - M)': float(np.max(np.abs(am @ L - M))),
        '부가가치_항등식_잔차(v·L - V)': float(np.max(np.abs(v[:, None] * L - V)))
    }
    valid = max(residuals.values()) < 1e-7
    if not valid:
        raise ValueError('계수 정합성 검증 실패: ' + str(residuals))

    col_sums = L.sum(axis=0)
    row_sums = L.sum(axis=1)
    mean_L = float(col_sums.mean())

    power_of_dispersion = col_sums / mean_L
    sensitivity_of_dispersion = row_sums / mean_L
    va_multipliers = V.sum(axis=0)
    imp_multipliers = M.sum(axis=0)

    linkages = []
    for i, (c, n) in enumerate(zip(codes, names)):
        pod = float(power_of_dispersion[i])
        sod = float(sensitivity_of_dispersion[i])
        if pod > 1.0 and sod > 1.0:
            category = '중간수요적 제조업형'
        elif pod > 1.0 and sod <= 1.0:
            category = '최종수요적 제조업형'
        elif pod <= 1.0 and sod > 1.0:
            category = '중간수요적 원시산업형'
        else:
            category = '최종수요적 원시·서비스형'

        linkages.append({
            'code': c,
            'name': n,
            'power': pod,
            'sensitivity': sod,
            'prodMultiplier': float(col_sums[i]),
            'vaMultiplier': float(va_multipliers[i]),
            'impMultiplier': float(imp_multipliers[i]),
            'category': category
        })
    linkages.sort(key=lambda r: r['power'], reverse=True)

    return emit({
        'sectors': [{'code': c, 'name': n} for c, n in zip(codes, names)],
        'sheets': sheets,
        'residuals': residuals,
        'linkages': linkages
    })

def explore(sheet, rowcode):
    rows = book[sheet]
    choices = [
        {'code': str(r[0]).strip(), 'name': str(r[1]).strip()}
        for r in rows[6:]
        if r and len(r) > 1 and r[0] is not None and r[1] is not None
    ]
    chosen = next((r for r in rows[6:] if r and str(r[0]).strip() == rowcode), None)
    if chosen is None:
        chosen = next((r for r in rows[6:] if r and len(r) > 1 and r[0] is not None and r[1] is not None), None)

    cells = []
    for i in range(2, len(rows[4])):
        if rows[4][i] is None:
            continue
        val = chosen[i] if i < len(chosen) else None
        if isinstance(val, (float, int)):
            val = float(val)
        elif val is not None:
            val = str(val)
        cells.append({
            'code': str(rows[4][i]).strip(),
            'name': str(rows[5][i] or '').strip(),
            'value': val
        })

    raw_unit = str(rows[3][0] or '').strip()
    if not raw_unit or '係数' in raw_unit or '계수' in raw_unit:
        unit_label = '단위: 무단위 계수 (비율)'
    else:
        unit_label = f'단위: {raw_unit}'

    return emit({
        'rows': choices,
        'selected': str(chosen[0]).strip(),
        'name': str(chosen[1]).strip(),
        'unit': unit_label,
        'cells': cells
    })

def simulate(payload):
    if not valid:
        raise ValueError('검증된 데이터가 없습니다.')
    shocks = json.loads(payload)
    f = np.zeros(len(codes))
    for s in shocks:
        a = float(s['amount'])
        if not np.isfinite(a):
            raise ValueError('유효한 숫자를 입력하세요.')
        f[codes.index(s['code'])] += a

    if np.isclose(f.sum(), 0):
        raise ValueError('최종수요 순변화량이 0이 아니어야 합니다.')

    x = L @ f
    m = M @ f
    v = V @ f

    result = [
        {
            'code': c,
            'name': n,
            'production': float(a),
            'imports': float(b),
            'valueAdded': float(d)
        }
        for c, n, a, b, d in zip(codes, names, x, m, v)
    ]
    result.sort(key=lambda r: abs(r['production']), reverse=True)

    return emit({
        'demand': float(f.sum()),
        'production': float(x.sum()),
        'imports': float(m.sum()),
        'valueAdded': float(v.sum()),
        'multiplier': float(x.sum() / f.sum()),
        'rows': result
    })
