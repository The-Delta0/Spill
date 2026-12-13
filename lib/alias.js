// Turns a scrambled code into a fun nickname like "Midnight Matcha".
// Nicknames only exist inside one post's comments, so they can't be used to
// follow someone across the wall.
const crypto = require('node:crypto');

const ADJ = [
  'Midnight', 'Spicy', 'Iced', 'Sleepy', 'Golden', 'Velvet', 'Sneaky', 'Lowkey', 'Chaotic', 'Silent',
  'Lavender', 'Honey', 'Cosmic', 'Salty', 'Sugary', 'Moody', 'Fizzy', 'Smoky', 'Frosted', 'Toasted',
  'Neon', 'Dreamy', 'Cheeky', 'Shy', 'Bold', 'Petty', 'Feral', 'Soft', 'Crispy', 'Mystery',
];
const NOUN = [
  'Matcha', 'Chai', 'Latte', 'Earl Grey', 'Boba', 'Biscuit', 'Teacup', 'Kettle', 'Scone', 'Mocha',
  'Croissant', 'Macaron', 'Cupcake', 'Teabag', 'Sugar Cube', 'Oolong', 'Hibiscus', 'Chamomile', 'Peppermint', 'Jasmine',
  'Muffin', 'Donut', 'Waffle', 'Pretzel', 'Cookie', 'Brownie', 'Espresso', 'Cocoa', 'Lemonade', 'Saffron',
];

function alias(tag) {
  const h = crypto.createHash('sha256').update(String(tag)).digest();
  return { name: `${ADJ[h[0] % ADJ.length]} ${NOUN[h[1] % NOUN.length]}`, hue: Math.round((h[2] / 255) * 360) };
}

module.exports = { alias };
