-- Seed 8 common default fixed FX rates to CNY (idempotent).
INSERT OR IGNORE INTO fx_default_rates (base_currency, quote_currency, rate_num, rate_den, enabled, updated_at) VALUES
    ('USD', 'CNY', 720, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('HKD', 'CNY',  92, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('EUR', 'CNY', 780, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('GBP', 'CNY', 910, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('JPY', 'CNY',  48, 1000, 1, '2026-01-01T00:00:00+08:00'),
    ('SGD', 'CNY', 535, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('AUD', 'CNY', 470, 100, 1, '2026-01-01T00:00:00+08:00'),
    ('CAD', 'CNY', 520, 100, 1, '2026-01-01T00:00:00+08:00');
