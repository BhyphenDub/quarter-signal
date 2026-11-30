
# Quarter-Signal API Documentation

## Core Endpoints

### GET /api/events
Real-time event stream for frontend updates

### GET /api/state
Current market state and portfolio information

### POST /api/paper/orders
Place a paper trade order

### GET /api/export/:type
Export data in various formats

## Multi-Player Endpoints

### GET /api/multi/state
Multi-market state information

### GET /api/multi/markets
List all available markets

### POST /api/multi/paper/orders
Place a paper order on a specific market

## Risk Management

### POST /api/risk/kill
Toggle kill switch for paper trading
