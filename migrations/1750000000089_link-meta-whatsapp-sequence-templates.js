/** Link CRM templates to Meta and record opt-in for a lead's primary number. */
exports.up = (pgm) => {
  pgm.addColumn('templates', { meta_whatsapp: { type: 'jsonb' } });
  pgm.addColumn('leads', { whatsapp_opt_in_phone: { type: 'varchar(50)' } });
};

exports.down = () => {
  throw new Error('Removing WhatsApp template links or saved consent requires a reviewed rollback.');
};
