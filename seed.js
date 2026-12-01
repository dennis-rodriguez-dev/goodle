'use strict';

// Starter trivia questions, grouped by subject.
// Each entry: [text, options[], index of the correct option, subject]
//
// SEED_VERSION: bump this whenever you change the list below. On startup the server
// applies any new version once: questions whose text already exists get their subject
// updated, and missing questions are inserted. Existing questions are never deleted.
const SEED_VERSION = 2;

const SEED_QUESTIONS = [
  // ---- Geography ----
  ['What is the capital city of Australia?', ['Sydney', 'Melbourne', 'Canberra', 'Perth'], 2, 'Geography'],
  ['How many continents are there?', ['5', '6', '7', '8'], 2, 'Geography'],
  ['What is the largest ocean on Earth?', ['Atlantic', 'Indian', 'Arctic', 'Pacific'], 3, 'Geography'],
  ['Which river is the longest in South America?', ['Orinoco', 'Amazon', 'Paraná', 'Magdalena'], 1, 'Geography'],
  ['What is the capital of Japan?', ['Osaka', 'Kyoto', 'Tokyo', 'Nagoya'], 2, 'Geography'],
  ['Which mountain is the highest above sea level?', ['K2', 'Kangchenjunga', 'Mount Everest', 'Lhotse'], 2, 'Geography'],
  ['Which country is the largest by land area?', ['Canada', 'China', 'Russia', 'United States'], 2, 'Geography'],
  ['What is the capital of the Philippines?', ['Cebu', 'Manila', 'Davao', 'Quezon City'], 1, 'Geography'],
  ['The Great Barrier Reef lies off the coast of which country?', ['Brazil', 'Australia', 'Mexico', 'Indonesia'], 1, 'Geography'],
  ['Nairobi is the capital of which African country?', ['Nigeria', 'Ethiopia', 'Kenya', 'Ghana'], 2, 'Geography'],

  // ---- Science ----
  ['Which planet is known as the Red Planet?', ['Venus', 'Mars', 'Jupiter', 'Mercury'], 1, 'Science'],
  ['What is the chemical symbol for gold?', ['Ag', 'Au', 'Gd', 'Go'], 1, 'Science'],
  ['Which gas do plants absorb from the air for photosynthesis?', ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Hydrogen'], 2, 'Science'],
  ['What is the hardest natural substance on Earth?', ['Quartz', 'Diamond', 'Steel', 'Granite'], 1, 'Science'],
  ['What is the largest planet in our solar system?', ['Saturn', 'Neptune', 'Jupiter', 'Earth'], 2, 'Science'],
  ['Which element has the atomic number 1?', ['Helium', 'Hydrogen', 'Oxygen', 'Carbon'], 1, 'Science'],
  ['Which organ pumps blood around the human body?', ['Liver', 'Lungs', 'Heart', 'Kidney'], 2, 'Science'],
  ['At sea level, water boils at how many degrees Celsius?', ['90', '100', '110', '120'], 1, 'Science'],
  ['Who developed the theory of general relativity?', ['Isaac Newton', 'Albert Einstein', 'Niels Bohr', 'Galileo Galilei'], 1, 'Science'],
  ['How many bones are in the adult human body?', ['156', '206', '256', '306'], 1, 'Science'],
  ['Which planet is closest to the Sun?', ['Venus', 'Earth', 'Mercury', 'Mars'], 2, 'Science'],
  ['Which vitamin does the body produce when skin is exposed to sunlight?', ['Vitamin A', 'Vitamin C', 'Vitamin D', 'Vitamin K'], 2, 'Science'],
  ['What is the largest mammal on Earth?', ['African elephant', 'Blue whale', 'Giraffe', 'Hippopotamus'], 1, 'Science'],
  ['Which country is home to the kangaroo?', ['New Zealand', 'South Africa', 'Australia', 'Brazil'], 2, 'Science'],

  // ---- History ----
  ['In which year did World War II end?', ['1943', '1944', '1945', '1946'], 2, 'History'],
  ['Who is widely regarded as the national hero of the Philippines?', ['Andres Bonifacio', 'Emilio Aguinaldo', 'José Rizal', 'Apolinario Mabini'], 2, 'History'],
  ['Who was the first President of the United States?', ['Thomas Jefferson', 'George Washington', 'Abraham Lincoln', 'John Adams'], 1, 'History'],
  ['In which year did the Berlin Wall fall?', ['1985', '1987', '1989', '1991'], 2, 'History'],
  ['Which ancient civilization built the pyramids of Giza?', ['Romans', 'Greeks', 'Egyptians', 'Mayans'], 2, 'History'],
  ['Who was the first person to walk on the Moon?', ['Buzz Aldrin', 'Neil Armstrong', 'Yuri Gagarin', 'John Glenn'], 1, 'History'],
  ['In which year did the Philippines declare independence from Spain?', ['1872', '1896', '1898', '1946'], 2, 'History'],
  ['Who founded the Katipunan?', ['José Rizal', 'Andres Bonifacio', 'Emilio Aguinaldo', 'Marcelo H. del Pilar'], 1, 'History'],
  ['In which year did the Titanic sink?', ['1905', '1912', '1918', '1923'], 1, 'History'],
  ['Ferdinand Magellan was killed in 1521 in which battle?', ['Battle of Manila Bay', 'Battle of Mactan', 'Battle of Tirad Pass', 'Battle of Bataan'], 1, 'History'],

  // ---- Math ----
  ['How many sides does a hexagon have?', ['5', '6', '7', '8'], 1, 'Math'],
  ['What is the smallest prime number?', ['0', '1', '2', '3'], 2, 'Math'],
  ['How many minutes are there in one day?', ['1,240', '1,440', '1,640', '1,840'], 1, 'Math'],
  ['What is the square root of 144?', ['10', '11', '12', '14'], 2, 'Math'],
  ['What is 15% of 200?', ['20', '25', '30', '35'], 2, 'Math'],
  ['What is 7 × 8?', ['54', '56', '58', '64'], 1, 'Math'],
  ['How many degrees are in a right angle?', ['45', '90', '180', '360'], 1, 'Math'],
  ['What is the value of pi rounded to two decimal places?', ['3.12', '3.14', '3.16', '3.18'], 1, 'Math'],
  ['What is 1/4 written as a percentage?', ['4%', '14%', '25%', '40%'], 2, 'Math'],
  ['What is the sum of the interior angles of a triangle?', ['90°', '180°', '270°', '360°'], 1, 'Math'],

  // ---- Technology ----
  ['In computing, what does "CPU" stand for?', ['Central Processing Unit', 'Computer Personal Unit', 'Central Program Utility', 'Core Processing Unit'], 0, 'Technology'],
  ['What does "HTML" stand for?', ['HyperText Markup Language', 'High Tech Modern Language', 'HyperText Machine Language', 'Home Tool Markup Language'], 0, 'Technology'],
  ['Which company developed the Windows operating system?', ['Apple', 'Google', 'Microsoft', 'IBM'], 2, 'Technology'],
  ['What does "URL" stand for?', ['Uniform Resource Locator', 'Universal Reference Link', 'Unified Resource Loader', 'User Request Line'], 0, 'Technology'],
  ['Which of these is a language for querying databases?', ['HTML', 'CSS', 'SQL', 'HTTP'], 2, 'Technology'],
  ['What does "RAM" stand for?', ['Read And Modify', 'Random Access Memory', 'Rapid Action Module', 'Remote Access Machine'], 1, 'Technology'],
  ['Which symbol starts a single-line comment in Python?', ['//', '#', '--', '/*'], 1, 'Technology'],
  ['What is the binary number 101 in decimal?', ['3', '4', '5', '6'], 2, 'Technology'],
  ['Which protocol encrypts web traffic between a browser and a website?', ['HTTP', 'FTP', 'HTTPS', 'SMTP'], 2, 'Technology'],
  ['Which company develops the Android operating system?', ['Apple', 'Google', 'Samsung', 'Microsoft'], 1, 'Technology'],

  // ---- Arts & Literature ----
  ['Who painted the Mona Lisa?', ['Michelangelo', 'Leonardo da Vinci', 'Raphael', 'Vincent van Gogh'], 1, 'Arts & Literature'],
  ['Who wrote "Romeo and Juliet"?', ['Charles Dickens', 'William Shakespeare', 'Jane Austen', 'Mark Twain'], 1, 'Arts & Literature'],
  ['Mixing blue and yellow paint gives which colour?', ['Purple', 'Green', 'Orange', 'Brown'], 1, 'Arts & Literature'],
  ['Who wrote the novel "Noli Me Tangere"?', ['Francisco Balagtas', 'José Rizal', 'Nick Joaquin', 'Lope K. Santos'], 1, 'Arts & Literature'],
  ['Who wrote the "Harry Potter" books?', ['J.R.R. Tolkien', 'J.K. Rowling', 'Roald Dahl', 'C.S. Lewis'], 1, 'Arts & Literature'],
  ['Who painted "The Starry Night"?', ['Claude Monet', 'Pablo Picasso', 'Vincent van Gogh', 'Salvador Dalí'], 2, 'Arts & Literature'],
  ['Who composed the "Moonlight Sonata"?', ['Mozart', 'Beethoven', 'Bach', 'Chopin'], 1, 'Arts & Literature'],
  ['Who painted the ceiling of the Sistine Chapel?', ['Leonardo da Vinci', 'Raphael', 'Michelangelo', 'Donatello'], 2, 'Arts & Literature'],
  ['Who wrote the novel "1984"?', ['Aldous Huxley', 'George Orwell', 'Ray Bradbury', 'H.G. Wells'], 1, 'Arts & Literature'],
  ['Which musical instrument has 88 keys?', ['Organ', 'Accordion', 'Piano', 'Harp'], 2, 'Arts & Literature'],

  // ---- General Knowledge ----
  ['What is the currency of Japan?', ['Won', 'Yuan', 'Yen', 'Ringgit'], 2, 'General Knowledge'],
  ['How many players does one team have on the field in a standard soccer match?', ['9', '10', '11', '12'], 2, 'General Knowledge'],
  ['How many days are there in a leap year?', ['364', '365', '366', '367'], 2, 'General Knowledge'],
  ['Which colour appears at the top of a rainbow?', ['Violet', 'Red', 'Blue', 'Yellow'], 1, 'General Knowledge'],
  ['How many players from one team are on the court in a basketball game?', ['4', '5', '6', '7'], 1, 'General Knowledge'],
  ['Which sport is played at Wimbledon?', ['Golf', 'Cricket', 'Tennis', 'Rugby'], 2, 'General Knowledge'],
  ['Which language has the most native speakers in the world?', ['English', 'Spanish', 'Hindi', 'Mandarin Chinese'], 3, 'General Knowledge'],
  ['How many strings does a standard guitar have?', ['4', '5', '6', '8'], 2, 'General Knowledge'],
  ['Which Olympic sport uses a shuttlecock?', ['Squash', 'Badminton', 'Table tennis', 'Volleyball'], 1, 'General Knowledge'],
  ['Which animal is traditionally called the "king of the jungle"?', ['Tiger', 'Elephant', 'Lion', 'Gorilla'], 2, 'General Knowledge'],
];

module.exports = { SEED_QUESTIONS, SEED_VERSION };
