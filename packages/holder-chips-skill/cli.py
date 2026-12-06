#!/usr/bin/env python3
"""命令行入口：python3 cli.py <地址> [--chain bsc] [--json]

贴什么都行，自动分流：
    合约地址 → 筹码分析（持有人构成 + 前排换手）
    钱包地址 → 钱包画像（盈亏 / 打法 / 风险）

    python3 cli.py 0xbeea1d618e533a387d941f58a7d4c9b7bd377777
    python3 cli.py 0xa11e739adf417f...            # 钱包
    python3 cli.py 0x... --wallet                 # 强制按钱包分析
    python3 cli.py 0x... --json | jq .
"""
from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor

import chain
import chips_skills as S
import wallet as W
import wallet_skill as WS

ICON = {"good": "🟢", "warn": "🟡", "bad": "🔴", "info": "⚪️"}
TONE = {"good": "\033[32m", "warn": "\033[33m", "bad": "\033[31m", "neutral": ""}
RESET = "\033[0m"


def analyze(ca, chain_name="bsc"):
    """并发拉 4 个端点，跑两项技能。返回 dict。"""
    # 先校验一次再并发 —— 否则非法地址会让 4 个端点各报一次同样的错，
    # 然后还输出一份全 0 的报告，看着像「这个币没数据」而不是「你输错了」。
    chain._ca(ca, chain_name)
    jobs = {
        "info": lambda: chain.token_info(ca, chain_name),
        "hstat": lambda: chain.holder_stat(ca, chain_name),
        "holders": lambda: chain.token_holders(ca, 100, chain_name),
        "tbuy": lambda: chain.top_buyers(ca, chain_name),
    }
    out = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {k: pool.submit(fn) for k, fn in jobs.items()}
        for k, fut in futs.items():
            try:
                out[k] = fut.result()
            except chain.DataError as exc:
                out[k] = None
                print("  ! %s 拉取失败：%s" % (k, exc), file=sys.stderr)

    info = out.get("info") or {}
    results = [
        S.smart_money(out.get("hstat") or {}, out.get("holders") or [], info),
        S.early_buyers(out.get("tbuy") or {}),
    ]
    # 两项等权 —— 主项目里它们在六项里分别是 22% / 19%，比例接近 1:1。
    # 刻意不用 round()：Python 的 round 是银行家舍入（round(62.5) == 62），
    # 而 JS 的 Math.round 半数进位（63）。两版会在 .5 上差 1 分，
    # 所以统一成「半数进位」的写法，跟 JS 对齐。
    score = int(sum(r["score"] for r in results) / len(results) + 0.5)
    return {"address": ca, "symbol": info.get("symbol"), "name": info.get("name"),
            "holder_count": int(S.f(info.get("holder_count"))),
            "chips_score": score, "grade": S.grade(score), "skills": results}


def analyze_wallet(addr, chain_name="bsc"):
    p = W.profile(addr, chain_name)
    return {"kind": "wallet", **WS.wallet_skill(p)}


def looks_like_token(ca, chain_name="bsc"):
    """先按代币试一次 —— 拿得到 symbol 就是币，拿不到就当钱包。

    刻意不看地址长相：代币合约和钱包地址都是 20 字节，长相完全一样，
    只能靠上游有没有这个币的记录来分。
    """
    try:
        return bool((chain.token_info(ca, chain_name) or {}).get("symbol"))
    except chain.DataError:
        return False


def render_wallet(r):
    print()
    print("  \033[1m%s\033[0m" % r["data"]["address"])
    print("  钱包评分 \033[1m%d\033[0m 分（%s）· %s" % (r["score"], r["grade"], r["verdict"]))
    if r["style"]:
        print("  打法：\033[36m%s\033[0m" % " · ".join(r["style"]))
    if r["data"]["tier"] != "full":
        print("  \033[33m[简档] 该地址不在盈利榜索引里，只有终身口径数据\033[0m")
    if r["metrics"]:
        print()
        for m in r["metrics"]:
            c = TONE.get(m.get("tone"), "")
            print("     %-16s %s%s%s" % (m["label"], c, m["value"], RESET if c else ""))
    if r["signals"]:
        print()
        for g in r["signals"]:
            print("     %s %s" % (ICON.get(g["level"], "·"), g["text"]))
            if g.get("detail"):
                print("        \033[2m%s\033[0m" % g["detail"])
    print()


def render(doc):
    print()
    print("  \033[1m%s\033[0m (%s)  持有人 %s" % (
        doc["symbol"] or "?", doc["address"][:8] + "…" + doc["address"][-6:],
        "{:,}".format(doc["holder_count"])))
    print("  筹码综合 \033[1m%d\033[0m 分（%s）" % (doc["chips_score"], doc["grade"]))
    for r in doc["skills"]:
        print()
        print("  ── %s · %d 分 ──" % (r["title"], r["score"]))
        print("     %s" % r["verdict"])
        if r["metrics"]:
            print()
            for m in r["metrics"]:
                c = TONE.get(m.get("tone"), "")
                print("     %-16s %s%s%s" % (m["label"], c, m["value"], RESET if c else ""))
        if r["signals"]:
            print()
            for g in r["signals"]:
                print("     %s %s" % (ICON.get(g["level"], "·"), g["text"]))
                if g.get("detail"):
                    print("        \033[2m%s\033[0m" % g["detail"])
    print()


def main():
    ap = argparse.ArgumentParser(
        description="筹码分析（代币）／ 钱包画像（钱包）—— 贴地址自动分流")
    ap.add_argument("address", help="合约地址 0x…")
    ap.add_argument("--chain", default="bsc")
    ap.add_argument("--json", action="store_true", help="输出原始 JSON")
    ap.add_argument("--wallet", action="store_true", help="强制按钱包分析")
    ap.add_argument("--token", action="store_true", help="强制按代币分析")
    a = ap.parse_args()
    try:
        as_wallet = a.wallet or (not a.token and not looks_like_token(a.address, a.chain))
        doc = analyze_wallet(a.address, a.chain) if as_wallet else analyze(a.address, a.chain)
    except chain.DataError as exc:
        sys.exit("错误：%s" % exc)
    if a.json:
        print(json.dumps(doc, ensure_ascii=False, indent=2))
    elif doc.get("kind") == "wallet":
        render_wallet(doc)
    else:
        render(doc)


if __name__ == "__main__":
    main()
