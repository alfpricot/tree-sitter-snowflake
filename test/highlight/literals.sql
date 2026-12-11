SELECT 42, 3.14, .5 FROM t;
--     ^ number
--         ^ float
--               ^ float
SELECT 1., 1e5, 1.5E-3, 0x1F FROM t;
--     ^ float
--         ^ float
--              ^ float
--                      ^ number
SELECT DATE '2024-01-01', TIME '10:00:00' FROM t;
--     ^ type.builtin
--          ^ string
--                        ^ type.builtin
--                             ^ string
