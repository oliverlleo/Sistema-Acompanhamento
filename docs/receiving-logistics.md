# Logística de recebimento

O prazo vigente continua em `deliveryEta`; a primeira previsão conhecida é preservada em `originalDeliveryEta`. O mapa `deliveryEtaHistory` registra as alterações, sem migrar ou inventar datas antigas. A fila usa a data de coleta quando o material está disponível para retirada. Reprogramar não altera quantidades. Ação de cobrança não encerra atraso. O histórico é exibido nos materiais comprados, inclusive recebidos. A seleção em lote aplica a mesma ação individualmente, informa falhas e recalcula resumos das obras. Perfis de compras e gerente alteram prazos; almoxarifado registra coleta/transporte; supervisor consulta.

Teste: `node --experimental-default-type=module tests/receiving-logistics.test.mjs`. Implantar as regras Firebase separadamente quando aplicável.
