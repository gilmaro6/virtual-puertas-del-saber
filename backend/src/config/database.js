const mysql = require('mysql2/promise');

function buildConnectionConfig(overrides = {}) {
  const useSsl = String(process.env.DB_SSL || '').toLowerCase() === 'true';
  const config = {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'puertas_del_saber_user',
    password: process.env.DB_PASSWORD || 'puertas_del_saber_pass',
    database: process.env.DB_NAME || 'puertas_del_saber_db',
    charset: 'utf8mb4',
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL !== 'false',
    ...overrides
  };

  if (useSsl && !config.ssl) {
    config.ssl = {
      minVersion: 'TLSv1.2',
      rejectUnauthorized: String(process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false'
    };
  }

  return config;
}

const pool = mysql.createPool(
  buildConnectionConfig({
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  })
);

async function testConnection() {
  const connection = await pool.getConnection();
  try {
    await connection.query('SELECT 1');
    return true;
  } finally {
    connection.release();
  }
}

module.exports = {
  pool,
  testConnection,
  buildConnectionConfig
};
