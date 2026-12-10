"""Projection and practice-boundary regression tests for modeled bot inventory."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi import HTTPException
import nautilus_api as api

NOW = 1_900_000_000.0
TICKER = 'KXBTC15M-TEST'
FLAGS = dict(execution_model='FULL_BUDGET_QUOTE_01158', modeled_liquidity=True,
             liquidity_verified=False, slippage_assumption='ZERO_SLIPPAGE_AT_OBSERVED_QUOTE')


def packet():
    book = dict(yes_bid=.17, yes_ask=.18, no_bid=.82, no_ask=.83)
    mark = dict(ticker=TICKER, qty=131, bid=.17, net_pnl=-3.97,
                source='PAPER_QUOTE_MODEL_01158', full_lot=True, observed_at=NOW, **FLAGS)
    row = dict(ticker=TICKER, side='YES', qty=131, remaining_qty=131,
               entry_ask=.18, entry_basis=24.94, closed=False, mark_valid=True,
               current_bid=.17, open_net_pnl=-3.97, last_verified_mark=mark,
               entry_context=dict(**FLAGS), **FLAGS)
    return dict(mode='PAPER_ONLY', readonly=True, server_now=NOW,
                application=dict(engine_version='0.0.11.59_EDGE_BURST_DIRECTIONAL_PAPER_ONLY'),
                asset=dict(symbol='BTC'),
                run=dict(run_id='PAPER_TEST', updated=NOW, fresh=True,
                         stopped=False, review=False, **FLAGS),
                market=dict(ticker=TICKER, time=NOW, close_ts=NOW+120, btc=50000, fresh=True),
                quote=dict(ticker=TICKER, source='KALSHI_PUBLIC_BOOK', fresh=True,
                           valid_until=NOW+3, last_verified=dict(ticker=TICKER, verified_at=NOW, **book), **book),
                positions=[row], trades=[dict(row, closed=True, exit_type='PAPER_QUOTE_MODEL_SALE')],
                accounting=dict(realized_net=1, basis='PAPER $25 QUOTE MODEL', **FLAGS))


class FullBudgetProjectionTests(unittest.TestCase):
    def test_projection_preserves_model_flags_and_exact_recorded_values(self):
        source = packet()
        original = deepcopy(source)
        public = api.sanitize_snapshot(source, 'BTC15M', NOW)
        self.assertEqual(public['asset']['symbol'], 'BTC15M')
        records = [public['run'], public['accounting'], public['positions'][0],
                   public['trades'][0], public['positions'][0]['last_verified_mark'],
                   public['positions'][0]['entry_context']]
        for record in records:
            for name, value in FLAGS.items():
                self.assertEqual(record[name], value)
        self.assertEqual(public['positions'][0]['last_verified_mark']['source'], 'PAPER_QUOTE_MODEL_01158')
        self.assertEqual(public['positions'][0]['current_bid'], .17)
        self.assertEqual(public['positions'][0]['qty'], 131)
        self.assertEqual(public['positions'][0]['entry_basis'], 24.94)
        self.assertEqual(public['quote'], source['quote'])
        self.assertEqual(source, original)

    def test_projection_stays_explicit_and_does_not_add_native_liquidity(self):
        source = packet()
        for record in [source['run'], source['accounting'], source['positions'][0],
                       source['positions'][0]['last_verified_mark']]:
            record['private_engine_debug'] = {'anything': 'not public'}
        public = api.sanitize_snapshot(source, 'BTC15M', NOW)
        for record in [public['run'], public['accounting'], public['positions'][0],
                       public['positions'][0]['last_verified_mark']]:
            self.assertNotIn('private_engine_debug', record)
            self.assertIs(record['liquidity_verified'], False)
        self.assertNotIn('execution_model', public['quote'])

    def test_modeled_position_does_not_supply_a_practice_quote(self):
        public = api.sanitize_snapshot(packet(), 'BTC15M', NOW)
        document = dict(receivedAt=NOW, snapshot=public)
        self.assertEqual(api.trusted_quote(document, 'BTC15M', TICKER, 'YES', 'buy', NOW), .18)
        with self.assertRaises(HTTPException):
            api.trusted_quote(document, 'BTC15M', TICKER, 'YES', 'buy', NOW+3.01)
        public['quote']['source'] = 'PAPER_QUOTE_MODEL_01158'
        with self.assertRaises(HTTPException):
            api.trusted_quote(document, 'BTC15M', TICKER, 'YES', 'buy', NOW)

    def test_stopped_review_and_old_contract_still_reject_practice(self):
        for change in ('stopped', 'review', 'contract'):
            public = api.sanitize_snapshot(packet(), 'BTC15M', NOW)
            if change == 'contract':
                public['market']['ticker'] = 'KXBTC15M-NEW'
            else:
                public['run'][change] = True
            with self.assertRaises(HTTPException):
                api.trusted_quote(dict(receivedAt=NOW, snapshot=public),
                                  'BTC15M', TICKER, 'YES', 'buy', NOW)


if __name__ == '__main__':
    unittest.main()
